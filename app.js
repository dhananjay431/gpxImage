(() => {
  'use strict';

  const MAX_FILE_BYTES = 20 * 1024 * 1024;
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
    if (route) renderRoute();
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