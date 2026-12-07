# Trailframe — GPX Map Studio

A standalone HTML, CSS, and JavaScript app for displaying GPX tracks on an OpenStreetMap map and downloading a transparent PNG route graphic.

## Run

Serve this directory with a local static server, for example:

```sh
python -m http.server 8000
```

Open `http://localhost:8000`. An internet connection is required for Leaflet and OSM tiles.

## Features

- Upload or drag and drop GPX files (up to 20 MB and 250,000 valid points).
- See the track path, start and finish markers, distance, track point count, and available elevation gain on OSM.
- Fit the map view to the imported route.
- Download a transparent-background PNG of the route. Choose from 9 aspect ratios and listed standard resolutions, set line color and width, and optionally include start/finish dots.

The PNG is rendered directly onto a cleared canvas, so it contains the route graphic but **not** the OSM basemap. Coordinates are projected to Web Mercator metres on both axes before fitting, preserving the track's shape and orientation. This keeps the image alpha-transparent and avoids embedding external map tiles. Start/finish dots are optional. The interactive map shows attribution to OpenStreetMap contributors; the public OSM tile endpoint is for development and is not an unlimited production CDN.# gpxImage
