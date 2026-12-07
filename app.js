(() => {
  'use strict';

  const MAX_FILE_BYTES = 20 * 1024 * 1024;
  const MAX_KML_BYTES = 50 * 1024 * 1024;
  const MAX_ARCHIVE_KML_BYTES = 100 * 1024 * 1024;
  const MAX_POINTS = 250000;
  const EXPORT_PADDING = 36;
  const $ = (selector) => document.querySelector(selector);
  const map = L.map('map', { zoomControl: false, preferCanvas: true, attributionControl: true }).setView([39.5, -98.35], 4);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',
  }).addTo(map);

  let routes = [];
  let routeLayers = [];
  let endpointMarkers = [];
  let converterLayers = [];
  let converterFiles = [];
  let converterPreview = [];
  let toastTimer;
  const resolutionPresets = {
    '16:9': [
      ['1280x720', '1280 × 720 · HD / 720p'], ['1366x768', '1366 × 768 · WXGA'], ['1920x1080', '1920 × 1080 · Full HD'],
      ['2560x1440', '2560 × 1440 · QHD / 2K'], ['3840x2160', '3840 × 2160 · 4K UHD'], ['7680x4320', '7680 × 4320 · 8K UHD'],
    ],
    '9:16': [['720x1280', '720 × 1280 · Vertical HD'], ['1080x1920', '1080 × 1920 · Vertical Full HD'], ['2160x3840', '2160 × 3840 · Vertical 4K']],
    '16:10': [['1280x800', '1280 × 800 · WXGA'], ['1920x1200', '1920 × 1200 · WUXGA'], ['2560x1600', '2560 × 1600 · WQXGA'], ['2880x1800', '2880 × 1800 · Retina']],
    '21:9': [['2560x1080', '2560 × 1080 · UW-FHD'], ['3440x1440', '3440 × 1440 · UW-QHD'], ['3840x1600', '3840 × 1600 · UW-QHD+'], ['5120x2160', '5120 × 2160 · 5K2K']],
    '32:9': [['3840x1080', '3840 × 1080 · DFHD'], ['5120x1440', '5120 × 1440 · DQHD'], ['7680x2160', '7680 × 2160 · DUHD']],
    '4:3': [['1024x768', '1024 × 768 · XGA'], ['1440x1080', '1440 × 1080 · HD 4:3'], ['1600x1200', '1600 × 1200 · UXGA'], ['2048x1536', '2048 × 1536 · iPad Retina']],
    '3:2': [['1920x1280', '1920 × 1280'], ['2256x1504', '2256 × 1504'], ['2880x1920', '2880 × 1920']],
    '1:1': [['1080x1080', '1080 × 1080'], ['2048x2048', '2048 × 2048']],
    '4:5': [['1080x1350', '1080 × 1350 · Portrait social']],
  };
  const exportSettings = { color: '#f70202', lineWidth: 5, width: 2160, height: 3840, ratio: '9:16', resolution: '2160x3840', showMarkers: false };

  function toast(message) {
    const element = $('#toast');
    element.textContent = message;
    element.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => element.classList.remove('show'), 2600);
  }

  function haversine(a, b) {
    const rad = (degrees) => degrees * Math.PI / 180;
    const dLat = rad(b[0] - a[0]);
    const dLng = rad(b[1] - a[1]);
    const firstLat = rad(a[0]);
    const secondLat = rad(b[0]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(firstLat) * Math.cos(secondLat) * Math.sin(dLng / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  function formatDistance(meters) {
    if (meters >= 100000) return `${(meters / 1000).toFixed(0)} km`;
    if (meters >= 10000) return `${(meters / 1000).toFixed(1)} km`;
    return `${(meters / 1000).toFixed(2)} km`;
  }

  function parseGpx(xmlText) {
    const xml = new DOMParser().parseFromString(xmlText, 'application/xml');
    if (xml.querySelector('parsererror') || xml.documentElement?.localName?.toLowerCase() !== 'gpx') {
      throw new Error('This file is not valid GPX XML.');
    }

    const points = [...xml.getElementsByTagNameNS('*', 'trkpt'), ...xml.getElementsByTagNameNS('*', 'rtept')];
    const coordinates = [];
    const seen = new Set();
    let elevationGain = 0;
    let previousElevation = null;

    for (const point of points) {
      const lat = Number(point.getAttribute('lat'));
      const lng = Number(point.getAttribute('lon'));
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
      const key = `${lat.toFixed(7)},${lng.toFixed(7)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      coordinates.push([lat, lng]);

      const elevationNode = point.getElementsByTagNameNS('*', 'ele')[0];
      const elevation = elevationNode ? Number(elevationNode.textContent) : NaN;
      if (Number.isFinite(elevation)) {
        if (previousElevation !== null && elevation > previousElevation) elevationGain += elevation - previousElevation;
        previousElevation = elevation;
      }
    }

    if (coordinates.length < 2) throw new Error('The GPX file must contain at least two valid track or route points.');
    if (coordinates.length > MAX_POINTS) throw new Error('This track has more than 250,000 points. Please simplify it before importing.');
    const distance = coordinates.slice(1).reduce((sum, point, index) => sum + haversine(coordinates[index], point), 0);
    return { coordinates, distance, elevationGain };
  }

  function endpointIcon(kind) {
    return L.divIcon({
      className: 'route-endpoint-icon',
      html: `<span class="endpoint-marker ${kind}" aria-hidden="true"></span>`,
      iconSize: [20, 20],
      iconAnchor: [10, 10],
    });
  }

  function renderRoute() {
    routeLayers.forEach((layer) => layer.remove());
    endpointMarkers.forEach((marker) => marker.remove());
    routeLayers = [];
    endpointMarkers = [];
    routes.forEach((route) => {
      routeLayers.push(L.polyline(route.coordinates, {
        color: exportSettings.color,
        weight: exportSettings.lineWidth,
        opacity: 0.94,
        lineCap: 'round',
        lineJoin: 'round',
        smoothFactor: 1,
      }).addTo(map));
      endpointMarkers.push(
        L.marker(route.coordinates[0], { icon: endpointIcon('start') }).bindTooltip(`${route.name} · Start`).addTo(map),
        L.marker(route.coordinates.at(-1), { icon: endpointIcon('finish') }).bindTooltip(`${route.name} · Finish`).addTo(map),
      );
    });
  }

  function fitRoute() {
    if (!routes.length) return;
    const points = routes.flatMap((route) => route.coordinates);
    map.fitBounds(L.latLngBounds(points), { padding: [70, 70], maxZoom: 15 });
  }

  function updateRouteUI() {
    const pointCount = routes.reduce((total, route) => total + route.coordinates.length, 0);
    const distance = routes.reduce((total, route) => total + route.distance, 0);
    const elevationGain = routes.reduce((total, route) => total + route.elevationGain, 0);
    const names = routes.map((route) => route.name);
    $('#route-info').hidden = routes.length === 0;
    $('#route-list').replaceChildren(...routes.map((route) => {
      const item = document.createElement('div');
      item.className = 'route-info-heading';
      const symbol = document.createElement('span');
      symbol.className = 'route-symbol';
      symbol.textContent = '⌁';
      const copy = document.createElement('div');
      copy.className = 'route-file-copy';
      const name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = route.name;
      name.title = route.name;
      const distanceLabel = document.createElement('span');
      distanceLabel.className = 'route-distance';
      distanceLabel.textContent = formatDistance(route.distance);
      const remove = document.createElement('button');
      remove.className = 'clear-button';
      remove.type = 'button';
      remove.setAttribute('aria-label', `Remove ${route.name}`);
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        routes = routes.filter((item) => item !== route);
        updateRouteUI();
      });
      copy.append(name, distanceLabel);
      item.append(symbol, copy, remove);
      return item;
    }));
    $('#point-count').textContent = pointCount.toLocaleString();
    $('#route-ascent').textContent = elevationGain ? `${Math.round(elevationGain).toLocaleString()} m` : '—';
    $('#map-title').textContent = routes.length === 1 ? names[0].replace(/\.gpx$/i, '') : `${routes.length} GPX routes`;
    $('#map-subtitle').textContent = `${formatDistance(distance)} combined · ${pointCount.toLocaleString()} track points`;
    $('#map-status').textContent = routes.length === 1 ? 'TRACK LOADED' : `${routes.length} TRACKS LOADED`;
    $('.live-dot').classList.add('is-live');
    $('#map-empty').hidden = routes.length > 0;
    $('#download-png').disabled = routes.length === 0;
    $('#save-state').textContent = routes.length ? `${routes.length} route${routes.length === 1 ? '' : 's'} loaded · PNG ready` : 'Ready for your route';
    if (!routes.length) {
      $('#map-title').textContent = 'A route worth remembering';
      $('#map-subtitle').textContent = 'Your GPX track will appear here';
      $('#map-status').textContent = 'WAITING FOR TRACK';
      $('.live-dot').classList.remove('is-live');
      map.setView([39.5, -98.35], 4);
      return;
    }
    renderRoute();
    fitRoute();
  }

  async function handleFiles(files) {
    const selectedFiles = [...files];
    if (!selectedFiles.length) return;
    $('#save-state').textContent = `Reading ${selectedFiles.length} GPX file${selectedFiles.length === 1 ? '' : 's'}…`;
    const loaded = [];
    const errors = [];
    for (const file of selectedFiles) {
      if (!file.name.toLowerCase().endsWith('.gpx') && file.type !== 'application/gpx+xml') {
        errors.push(`${file.name}: not a GPX file`);
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        errors.push(`${file.name}: larger than 20 MB`);
        continue;
      }
      try {
        const parsed = parseGpx(await file.text());
        loaded.push({ ...parsed, name: file.name });
      } catch (error) {
        errors.push(`${file.name}: ${error.message || 'could not read file'}`);
      }
    }
    routes.push(...loaded);
    updateRouteUI();
    if (loaded.length && errors.length) toast(`Loaded ${loaded.length} route${loaded.length === 1 ? '' : 's'}. Skipped ${errors.length} file${errors.length === 1 ? '' : 's'}: ${errors.join('; ')}`);
    else if (loaded.length) toast(`Loaded ${loaded.length} route${loaded.length === 1 ? '' : 's'}.`);
    else toast(errors.join('; ') || 'Could not read GPX files.');
    $('#save-state').textContent = routes.length ? `${routes.length} route${routes.length === 1 ? '' : 's'} loaded · PNG ready` : 'Ready for your route';
  }

  async function unzipKmz(file) {
    const buffer = await file.arrayBuffer();
    const view = new DataView(buffer);
    let endOffset = -1;
    for (let offset = Math.max(0, view.byteLength - 65557); offset <= view.byteLength - 22; offset += 1) {
      if (view.getUint32(offset, true) === 0x06054b50) endOffset = offset;
    }
    if (endOffset < 0) throw new Error('The file is not a valid KMZ archive.');
    const entryCount = view.getUint16(endOffset + 10, true);
    if (entryCount > 1000) throw new Error('The archive contains too many entries (maximum 1,000).');
    let cursor = view.getUint32(endOffset + 16, true);
    const decoder = new TextDecoder();
    const entries = [];
    let totalKmlBytes = 0;
    for (let index = 0; index < entryCount; index += 1) {
      if (cursor + 46 > view.byteLength) throw new Error('The archive directory is damaged.');
      if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error('The KMZ archive is damaged.');
      const method = view.getUint16(cursor + 10, true);
      const compressedSize = view.getUint32(cursor + 20, true);
      const nameLength = view.getUint16(cursor + 28, true);
      const extraLength = view.getUint16(cursor + 30, true);
      const commentLength = view.getUint16(cursor + 32, true);
      const localOffset = view.getUint32(cursor + 42, true);
      if (cursor + 46 + nameLength + extraLength + commentLength > view.byteLength) throw new Error('The archive directory is damaged.');
      const name = decoder.decode(new Uint8Array(buffer, cursor + 46, nameLength));
      cursor += 46 + nameLength + extraLength + commentLength;
      const isKml = /\.kml$/i.test(name);
      if (!isKml || name.endsWith('/')) continue;
      if (localOffset + 30 > view.byteLength || view.getUint32(localOffset, true) !== 0x04034b50) throw new Error('The KMZ archive is damaged.');
      const dataOffset = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
      if (dataOffset + compressedSize > view.byteLength) throw new Error('The KMZ archive is damaged.');
      const compressed = new Uint8Array(buffer, dataOffset, compressedSize);
      let contents;
      if (method === 0) contents = compressed;
      else if (method === 8 && typeof DecompressionStream !== 'undefined') {
        const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        contents = new Uint8Array(await new Response(stream).arrayBuffer());
      } else throw new Error('This browser cannot decompress this KMZ archive. Try a current version of Chrome, Edge, or Firefox.');
      if (contents.byteLength > MAX_KML_BYTES) throw new Error(`${name} expands beyond the 50 MB per-document limit.`);
      totalKmlBytes += contents.byteLength;
      if (totalKmlBytes > MAX_ARCHIVE_KML_BYTES) throw new Error('KML documents in an archive may expand to a maximum of 100 MB total.');
      entries.push({ name, text: decoder.decode(contents) });
    }
    if (!entries.length) throw new Error('No KML document was found inside this KMZ file.');
    return entries;
  }

  function parseKml(kmlText) {
    const xml = new DOMParser().parseFromString(kmlText, 'application/xml');
    if (xml.querySelector('parsererror')) throw new Error('The file contains invalid KML.');
    const result = { tracks: [], points: [] };
    const parseCoordinates = (text) => text.trim().split(/\s+/).map((tuple) => {
      const [longitude, latitude, elevation] = tuple.split(',').map(Number);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
      return { latitude, longitude, elevation: Number.isFinite(elevation) ? elevation : null };
    }).filter(Boolean);
    const children = (node, localName) => [...node.children].filter((child) => child.localName === localName);
    const coordinatesIn = (node) => {
      const coordinatesNode = [...node.getElementsByTagNameNS('*', 'coordinates')][0];
      if (coordinatesNode) return parseCoordinates(coordinatesNode.textContent);
      const times = [...node.getElementsByTagNameNS('*', 'when')].map((when) => when.textContent.trim());
      return [...node.getElementsByTagNameNS('*', 'coord')].map((coord, index) => {
        const [longitude, latitude, elevation] = coord.textContent.trim().split(/\s+/).map(Number);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
        const time = times[index] && Number.isFinite(Date.parse(times[index])) ? new Date(times[index]).toISOString() : null;
        return { latitude, longitude, elevation: Number.isFinite(elevation) ? elevation : null, time };
      }).filter(Boolean);
    };
    const visitGeometry = (geometry, name) => {
      if (geometry.localName === 'MultiGeometry') {
        children(geometry, 'Point').concat(children(geometry, 'LineString'), children(geometry, 'Track'), children(geometry, 'Polygon'), children(geometry, 'MultiGeometry')).forEach((child) => visitGeometry(child, name));
      } else if (geometry.localName === 'Point') {
        result.points.push(...coordinatesIn(geometry).map((point) => ({ ...point, name })));
      } else if (geometry.localName === 'LineString' || geometry.localName === 'Track') {
        const coordinates = coordinatesIn(geometry);
        if (coordinates.length >= 2) result.tracks.push({ name, coordinates, polygon: false });
      } else if (geometry.localName === 'Polygon') {
        const rings = [...geometry.getElementsByTagNameNS('*', 'LinearRing')];
        rings.forEach((ring, index) => {
          const coordinates = coordinatesIn(ring);
          if (coordinates.length >= 3) result.tracks.push({ name: index ? `${name} (inner boundary ${index})` : `${name} (boundary)`, coordinates, polygon: true });
        });
      }
    };
    for (const placemark of xml.getElementsByTagNameNS('*', 'Placemark')) {
      const name = placemark.getElementsByTagNameNS('*', 'name')[0]?.textContent.trim() || `Feature ${result.tracks.length + result.points.length + 1}`;
      const geometries = [...placemark.children].filter((child) => ['Point', 'LineString', 'Track', 'Polygon', 'MultiGeometry'].includes(child.localName));
      geometries.forEach((geometry) => visitGeometry(geometry, name));
    }
    if (!result.tracks.length && !result.points.length) throw new Error('No supported point, line or polygon features were found.');
    return result;
  }

  function featureCollectionToGpx(collection, options) {
    const escapeXml = (value) => String(value).replace(/[<>&"']/g, (char) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char]);
    const tag = (point, name) => `<${name} lat="${point.latitude}" lon="${point.longitude}">${point.elevation === null ? '' : `<ele>${point.elevation}</ele>`}${point.time ? `<time>${escapeXml(point.time)}</time>` : ''}</${name}>`;
    const points = options.includePoints ? collection.points.map((point) => `<wpt lat="${point.latitude}" lon="${point.longitude}">${point.elevation === null ? '' : `<ele>${point.elevation}</ele>`}${point.time ? `<time>${escapeXml(point.time)}</time>` : ''}<name>${escapeXml(point.name)}</name></wpt>`).join('') : '';
    const lines = collection.tracks.filter((line) => options.includePolygons || !line.polygon).map((line) => options.lineOutput === 'route'
      ? `<rte><name>${escapeXml(line.name)}</name>${line.coordinates.map((point) => tag(point, 'rtept')).join('')}</rte>`
      : `<trk><name>${escapeXml(line.name)}</name><trkseg>${line.coordinates.map((point) => tag(point, 'trkpt')).join('')}</trkseg></trk>`).join('');
    if (!points && !lines) throw new Error('No features match the selected conversion options.');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Trailframe KMZ Converter" xmlns="http://www.topografix.com/GPX/1/1">${points}${lines}</gpx>`;
  }

  async function readConversionInput(file) {
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.kml')) return [{ name: file.name, text: await file.text() }];
    if (lowerName.endsWith('.kmz') || lowerName.endsWith('.zip')) return unzipKmz(file);
    throw new Error('Choose a .kmz, .kml, or .zip file.');
  }

  function updateConverterReview() {
    converterLayers.forEach((layer) => layer.remove());
    converterLayers = [];
    const features = converterPreview.flatMap((item) => [...item.data.tracks.map((feature) => ({ ...feature, source: item.name })), ...item.data.points.map((feature) => ({ coordinates: [feature], name: feature.name, point: true, source: item.name }))]);
    $('#converter-file-list').replaceChildren(...converterFiles.map((item) => {
      const row = document.createElement('div');
      row.className = 'converter-file';
      const filename = document.createElement('span');
      filename.textContent = item.name;
      filename.title = item.name;
      const count = document.createElement('small');
      count.textContent = item.error || `${item.kmlCount} KML · ${item.featureCount} features`;
      row.append(filename, count);
      return row;
    }));
    const pointCount = converterPreview.reduce((sum, item) => sum + item.data.points.length, 0);
    const lineCount = converterPreview.reduce((sum, item) => sum + item.data.tracks.filter((line) => !line.polygon).length, 0);
    const polygonCount = converterPreview.reduce((sum, item) => sum + item.data.tracks.filter((line) => line.polygon).length, 0);
    $('#converter-summary').textContent = `${converterPreview.length} file${converterPreview.length === 1 ? '' : 's'} reviewed · ${pointCount} points · ${lineCount} lines · ${polygonCount} polygon boundaries`;
    $('#download-converted').disabled = !converterPreview.length;
    $('#converter-review').hidden = converterFiles.length === 0;
    for (const feature of features) {
      if (feature.point) converterLayers.push(L.circleMarker([feature.coordinates[0].latitude, feature.coordinates[0].longitude], { radius: 5, color: '#287752', fillOpacity: 0.85 }).bindTooltip(feature.name).addTo(map));
      else converterLayers.push(L.polyline(feature.coordinates.map((point) => [point.latitude, point.longitude]), { color: feature.polygon ? '#e3944a' : '#287752', weight: 3, dashArray: feature.polygon ? '6 5' : null }).bindTooltip(`${feature.source} · ${feature.name}`).addTo(map));
    }
    const boundsPoints = features.flatMap((feature) => feature.coordinates.map((point) => [point.latitude, point.longitude]));
    if (boundsPoints.length) map.fitBounds(L.latLngBounds(boundsPoints), { padding: [70, 70], maxZoom: 15 });
  }

  async function convertKmzFiles(files) {
    const selectedFiles = [...files];
    if (!selectedFiles.length) return;
    converterFiles = [];
    converterPreview = [];
    $('#converter-review').hidden = true;
    $('#save-state').textContent = `Reviewing ${selectedFiles.length} input file${selectedFiles.length === 1 ? '' : 's'}…`;
    for (const file of selectedFiles) {
      if (file.size > MAX_FILE_BYTES) {
        converterFiles.push({ name: file.name, error: 'Larger than 20 MB', kmlCount: 0, featureCount: 0 });
        continue;
      }
      try {
        const kmlEntries = await readConversionInput(file);
        const parsedEntries = kmlEntries.map((entry) => ({ name: entry.name, data: parseKml(entry.text) }));
        const features = parsedEntries.reduce((sum, entry) => sum + entry.data.tracks.length + entry.data.points.length, 0);
        converterFiles.push({ name: file.name, kmlCount: parsedEntries.length, featureCount: features });
        converterPreview.push(...parsedEntries.map((entry) => ({ ...entry, name: `${file.name} · ${entry.name}` })));
      } catch (error) {
        converterFiles.push({ name: file.name, error: error.message || 'Could not read file', kmlCount: 0, featureCount: 0 });
      }
    }
    const uniqueNames = new Map();
    for (const item of converterPreview) {
      const base = item.name.replace(/\.[^.]+$/, '').replace(/[^a-z0-9-_]+/gi, '-') || 'converted';
      const count = uniqueNames.get(base) || 0;
      uniqueNames.set(base, count + 1);
      item.outputName = `${base}${count ? `-${count + 1}` : ''}.gpx`;
    }
    updateConverterReview();
    $('#save-state').textContent = converterPreview.length ? 'Conversion ready · review features and options' : 'No convertible features found';
    if (!converterPreview.length) toast('No convertible KML features found in the selected files.');
    else toast(`Reviewed ${converterPreview.length} KML document${converterPreview.length === 1 ? '' : 's'}. Choose options, then download the ZIP.`);
  }

  function crc32(bytes) {
    let crc = -1;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ -1) >>> 0;
  }

  function createZip(files) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    for (const file of files) {
      const name = encoder.encode(file.name);
      const data = encoder.encode(file.text);
      const crc = crc32(data);
      const local = new Uint8Array(30 + name.length);
      const localView = new DataView(local.buffer);
      localView.setUint32(0, 0x04034b50, true); localView.setUint16(4, 20, true); localView.setUint16(6, 0x0800, true);
      localView.setUint32(14, crc, true); localView.setUint32(18, data.length, true); localView.setUint32(22, data.length, true);
      localView.setUint16(26, name.length, true); local.set(name, 30);
      localParts.push(local, data);
      const central = new Uint8Array(46 + name.length);
      const centralView = new DataView(central.buffer);
      centralView.setUint32(0, 0x02014b50, true); centralView.setUint16(4, 20, true); centralView.setUint16(6, 20, true);
      centralView.setUint16(8, 0x0800, true); centralView.setUint32(16, crc, true); centralView.setUint32(20, data.length, true); centralView.setUint32(24, data.length, true);
      centralView.setUint16(28, name.length, true); centralView.setUint32(42, offset, true); central.set(name, 46);
      centralParts.push(central);
      offset += local.length + data.length;
    }
    const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true); endView.setUint16(8, files.length, true); endView.setUint16(10, files.length, true);
    endView.setUint32(12, centralSize, true); endView.setUint32(16, offset, true);
    return new Blob([...localParts, ...centralParts, end], { type: 'application/zip' });
  }

  function downloadConvertedZip() {
    const options = { lineOutput: $('#line-output').value, includePoints: $('#include-points').checked, includePolygons: $('#include-polygons').checked };
    const outputFiles = [];
    const errors = [];
    for (const item of converterPreview) {
      try {
        const text = featureCollectionToGpx(item.data, options);
        outputFiles.push({ name: item.outputName, text });
      } catch (error) {
        errors.push(`${item.name}: ${error.message}`);
      }
    }
    if (!outputFiles.length) return toast(errors.join('; ') || 'No GPX files to download.');
    const blob = createZip(outputFiles);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'converted-gpx-files.zip';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast(errors.length ? `Downloaded ${outputFiles.length} GPX files in ZIP. ${errors.join('; ')}` : `Downloaded ${outputFiles.length} separate GPX files in ZIP.`);
  }

  function mercatorPoint(latitude, longitude) {
    const clamped = Math.max(-85.05112878, Math.min(85.05112878, latitude));
    const radians = clamped * Math.PI / 180;
    // Both projected axes use Web Mercator metres; raw longitude degrees must
    // not be mixed with projected latitude or the exported track gets squashed.
    return [6378137 * longitude * Math.PI / 180, 6378137 * Math.log(Math.tan(Math.PI / 4 + radians / 2))];
  }

  function populateResolutionOptions(ratio, preferredResolution) {
    const select = $('#export-size');
    const presets = resolutionPresets[ratio] || resolutionPresets['16:9'];
    select.replaceChildren(...presets.map(([value, label]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      return option;
    }));
    select.value = presets.some(([value]) => value === preferredResolution) ? preferredResolution : presets[0][0];
    exportSettings.resolution = select.value;
    [exportSettings.width, exportSettings.height] = select.value.split('x').map(Number);
    updateExportPreview();
  }

  function updateExportPreview() {
    $('#selected-dimensions').textContent = `${exportSettings.width.toLocaleString()} × ${exportSettings.height.toLocaleString()}`;
  }

  function downloadPng() {
    if (!routes.length) return toast('Upload a GPX file first.');

    const canvas = document.createElement('canvas');
    canvas.width = exportSettings.width;
    canvas.height = exportSettings.height;
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) return toast('PNG export is not available in this browser.');

    // Canvas is never filled: its background remains fully transparent.
    context.clearRect(0, 0, canvas.width, canvas.height);
    const projectedRoutes = routes.map((route) => route.coordinates.map(([lat, lng]) => mercatorPoint(lat, lng)));
    const projected = projectedRoutes.flat();
    const bounds = projected.reduce((result, [x, y]) => ({
      minX: Math.min(result.minX, x), maxX: Math.max(result.maxX, x),
      minY: Math.min(result.minY, y), maxY: Math.max(result.maxY, y),
    }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });
    const spanX = bounds.maxX - bounds.minX || 1;
    const spanY = bounds.maxY - bounds.minY || 1;
    const padding = Math.max(EXPORT_PADDING, Math.round(Math.min(canvas.width, canvas.height) * 0.035));
    const usableWidth = canvas.width - padding * 2;
    const usableHeight = canvas.height - padding * 2;
    const scale = Math.min(usableWidth / spanX, usableHeight / spanY);
    const drawWidth = spanX * scale;
    const drawHeight = spanY * scale;
    const offsetX = (canvas.width - drawWidth) / 2;
    const offsetY = (canvas.height - drawHeight) / 2;
    const project = ([x, y]) => [offsetX + (x - bounds.minX) * scale, offsetY + (bounds.maxY - y) * scale];

    context.lineJoin = 'round';
    context.lineCap = 'round';
    context.strokeStyle = exportSettings.color;
    context.lineWidth = Math.max(1, exportSettings.lineWidth * Math.min(canvas.width, canvas.height) / 1080);
    projectedRoutes.forEach((coordinates) => {
      context.beginPath();
      coordinates.forEach((coordinate, index) => {
        const [x, y] = project(coordinate);
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.stroke();
    });

    const markerRadius = Math.max(5, context.lineWidth * 1.4);
    const drawEndpoint = (coordinate, fill) => {
      const [x, y] = project(coordinate);
      context.beginPath();
      context.arc(x, y, markerRadius + 4, 0, Math.PI * 2);
      context.fillStyle = '#ffffff';
      context.fill();
      context.beginPath();
      context.arc(x, y, markerRadius, 0, Math.PI * 2);
      context.fillStyle = fill;
      context.fill();
    };
    if (exportSettings.showMarkers) {
      projectedRoutes.forEach((coordinates) => {
        drawEndpoint(coordinates[0], '#43a66c');
        drawEndpoint(coordinates.at(-1), '#ee795e');
      });
    }

    canvas.toBlob((blob) => {
      if (!blob) return toast('Could not generate the PNG. Please try again.');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const baseName = routes.length === 1 ? routes[0].name.replace(/\.gpx$/i, '') : `${routes.length}-gpx-routes`;
      link.download = `${baseName.replace(/[^a-z0-9-_]+/gi, '-').replace(/^-|-$/g, '') || 'gpx-route'}-transparent.png`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast('Transparent route PNG downloaded.');
    }, 'image/png');
  }

  $('#gpx-file').addEventListener('change', (event) => {
    handleFiles(event.currentTarget.files || []);
    event.currentTarget.value = '';
  });
  $('#convert-kmz').addEventListener('click', () => $('#kmz-files').click());
  $('#kmz-files').addEventListener('change', (event) => {
    convertKmzFiles(event.currentTarget.files || []);
    event.currentTarget.value = '';
  });
  $('#download-converted').addEventListener('click', downloadConvertedZip);
  const dropZone = $('#drop-zone');
  dropZone.addEventListener('dragover', (event) => { event.preventDefault(); dropZone.classList.add('is-over'); });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('is-over'));
  dropZone.addEventListener('drop', (event) => {
    event.preventDefault(); dropZone.classList.remove('is-over'); handleFiles(event.dataTransfer.files || []);
  });
  dropZone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); $('#gpx-file').click(); }
  });

  $('#download-png').addEventListener('click', downloadPng);
  $('#fit-route').addEventListener('click', fitRoute);
  $('#clear-routes').addEventListener('click', () => {
    routes = [];
    $('#route-info').hidden = true;
    updateRouteUI();
  });
  $('#export-settings').addEventListener('click', () => $('#settings-dialog').showModal());
  $('#aspect-ratio').addEventListener('change', (event) => populateResolutionOptions(event.currentTarget.value));
  $('#route-color').addEventListener('input', (event) => {
    exportSettings.color = event.currentTarget.value;
    $('#color-value').textContent = exportSettings.color.toUpperCase();
    if (routes.length) renderRoute();
  });
  $('#line-width').addEventListener('input', (event) => {
    exportSettings.lineWidth = Number(event.currentTarget.value);
    $('#line-width-value').textContent = `${exportSettings.lineWidth} px`;
  });
  $('#show-markers').addEventListener('change', (event) => {
    exportSettings.showMarkers = event.currentTarget.checked;
  });
  $('#export-size').addEventListener('change', (event) => {
    exportSettings.resolution = event.currentTarget.value;
    [exportSettings.width, exportSettings.height] = event.currentTarget.value.split('x').map(Number);
    updateExportPreview();
  });
  $('#save-settings').addEventListener('click', () => {
    exportSettings.ratio = $('#aspect-ratio').value;
    $('#settings-dialog').close();
    toast(`Export set to ${exportSettings.width} × ${exportSettings.height} transparent PNG.`);
  });
  $('#settings-dialog').addEventListener('click', (event) => { if (event.target === event.currentTarget) event.currentTarget.close(); });

  $('#aspect-ratio').value = exportSettings.ratio;
  $('#route-color').value = exportSettings.color;
  $('#color-value').textContent = exportSettings.color.toUpperCase();
  populateResolutionOptions(exportSettings.ratio, exportSettings.resolution);

  window.addEventListener('resize', () => map.invalidateSize());
  setTimeout(() => map.invalidateSize(), 100);
})();