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

  let route = null;
  let routeLayer = null;
  let startMarker = null;
  let finishMarker = null;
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
    if (!route) return;
    if (routeLayer) routeLayer.remove();
    if (startMarker) startMarker.remove();
    if (finishMarker) finishMarker.remove();

    routeLayer = L.polyline(route.coordinates, {
      color: exportSettings.color,
      weight: exportSettings.lineWidth,
      opacity: 0.94,
      lineCap: 'round',
      lineJoin: 'round',
      smoothFactor: 1,
    }).addTo(map);
    startMarker = L.marker(route.coordinates[0], { icon: endpointIcon('start') }).bindTooltip('Start').addTo(map);
    finishMarker = L.marker(route.coordinates.at(-1), { icon: endpointIcon('finish') }).bindTooltip('Finish').addTo(map);
  }

  function fitRoute() {
    if (!route) return;
    map.fitBounds(L.latLngBounds(route.coordinates), { padding: [70, 70], maxZoom: 15 });
  }

  function updateRouteUI(fileName) {
    const first = route.coordinates[0];
    const last = route.coordinates.at(-1);
    $('#route-info').hidden = false;
    $('#file-name').textContent = fileName;
    $('#file-name').title = fileName;
    $('#route-distance').textContent = formatDistance(route.distance);
    $('#point-count').textContent = route.coordinates.length.toLocaleString();
    $('#route-ascent').textContent = route.elevationGain ? `${Math.round(route.elevationGain).toLocaleString()} m` : '—';
    $('#start-label').textContent = `${first[0].toFixed(4)}, ${first[1].toFixed(4)}`;
    $('#finish-label').textContent = `${last[0].toFixed(4)}, ${last[1].toFixed(4)}`;
    $('#map-title').textContent = fileName.replace(/\.gpx$/i, '') || 'GPX journey';
    $('#map-subtitle').textContent = `${formatDistance(route.distance)} · ${route.coordinates.length.toLocaleString()} track points`;
    $('#map-status').textContent = 'TRACK LOADED';
    $('.live-dot').classList.add('is-live');
    $('#map-empty').hidden = true;
    $('#download-png').disabled = false;
    $('#save-state').textContent = 'Route loaded · PNG ready';
    renderRoute();
    fitRoute();
  }

  async function handleFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.gpx') && file.type !== 'application/gpx+xml') {
      toast('Please choose a .gpx file.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      toast('GPX files must be 20 MB or smaller.');
      return;
    }
    $('#save-state').textContent = 'Reading GPX track…';
    try {
      const parsed = parseGpx(await file.text());
      route = { ...parsed, name: file.name };
      updateRouteUI(file.name);
      toast(`Loaded ${route.coordinates.length.toLocaleString()} track points.`);
    } catch (error) {
      $('#save-state').textContent = 'Could not load GPX';
      toast(error.message || 'Could not read this GPX file.');
    }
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
    if (!route || route.coordinates.length < 2) return toast('Upload a GPX file first.');

    const canvas = document.createElement('canvas');
    canvas.width = exportSettings.width;
    canvas.height = exportSettings.height;
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) return toast('PNG export is not available in this browser.');

    // Canvas is never filled: its background remains fully transparent.
    context.clearRect(0, 0, canvas.width, canvas.height);
    const projected = route.coordinates.map(([lat, lng]) => mercatorPoint(lat, lng));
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
    context.beginPath();
    projected.forEach((coordinate, index) => {
      const [x, y] = project(coordinate);
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.stroke();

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
      drawEndpoint(projected[0], '#43a66c');
      drawEndpoint(projected.at(-1), '#ee795e');
    }

    canvas.toBlob((blob) => {
      if (!blob) return toast('Could not generate the PNG. Please try again.');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${route.name.replace(/\.gpx$/i, '').replace(/[^a-z0-9-_]+/gi, '-').replace(/^-|-$/g, '') || 'gpx-route'}-transparent.png`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast('Transparent route PNG downloaded.');
    }, 'image/png');
  }

  $('#gpx-file').addEventListener('change', (event) => handleFile(event.currentTarget.files?.[0]));
  const dropZone = $('#drop-zone');
  dropZone.addEventListener('dragover', (event) => { event.preventDefault(); dropZone.classList.add('is-over'); });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('is-over'));
  dropZone.addEventListener('drop', (event) => {
    event.preventDefault(); dropZone.classList.remove('is-over'); handleFile(event.dataTransfer.files?.[0]);
  });
  dropZone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); $('#gpx-file').click(); }
  });

  $('#download-png').addEventListener('click', downloadPng);
  $('#fit-route').addEventListener('click', fitRoute);
  $('#clear-route').addEventListener('click', () => {
    route = null;
    routeLayer?.remove(); startMarker?.remove(); finishMarker?.remove();
    routeLayer = startMarker = finishMarker = null;
    $('#route-info').hidden = true;
    $('#map-empty').hidden = false;
    $('#download-png').disabled = true;
    $('#map-title').textContent = 'A route worth remembering';
    $('#map-subtitle').textContent = 'Your GPX track will appear here';
    $('#map-status').textContent = 'WAITING FOR TRACK';
    $('.live-dot').classList.remove('is-live');
    $('#save-state').textContent = 'Ready for your route';
    map.setView([39.5, -98.35], 4);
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