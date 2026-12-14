// Commands exposed by Kano, eg as MCP tools through the Kalisio MCP hub.
// They are described as data so that they are shared by the server, which lists and validates them,
// and the client which executes them as all of them target the Kano client opened by the user.
// Names are the ones of the underlying activity methods, eg 'showLayer', the target activity being an input.

const activityProperty = {
  type: 'string',
  enum: ['map', 'globe'],
  default: 'map',
  description: 'Target activity: "map" for the 2D map (default) or "globe" for the 3D globe.'
}
const layerNameProperty = {
  type: 'string',
  minLength: 1,
  description: 'Name of the layer as listed by getLayers.'
}
const geoJsonProperty = {
  type: 'object',
  description: 'GeoJSON Feature or FeatureCollection. Templates (lodash or JavaScript template syntax) are not allowed ' +
    'outside of features, the HTML content of feature tooltips and popups is sanitized and their templates are ignored.'
}

function defineActivityCommand (name, description, effects = 'write', properties = {}, required = []) {
  return {
    name,
    description,
    effects,
    target: 'client',
    inputSchema: {
      type: 'object',
      properties: Object.assign({}, properties, { activity: activityProperty }),
      required
    }
  }
}

function defineLayerCommand (name, description, effects = 'write') {
  return defineActivityCommand(name, description, effects, { name: layerNameProperty }, ['name'])
}

function defineTimeCommand (name, description, effects = 'write', properties = {}, required = []) {
  return {
    name,
    description,
    effects,
    target: 'client',
    inputSchema: { type: 'object', properties, required }
  }
}

export const commands = [
  defineActivityCommand('switchActivity', 'Display the 2D map or the 3D globe in Kano.'),
  defineActivityCommand('getLayers', 'List the layers available in Kano (name, label, type, category, etc.). ' +
    'Use the layer name returned here as input of the other layer commands.', 'read', {
    filter: { type: 'object', description: 'Optional MongoDB-like filter on layer properties, e.g. { "type": "OverlayLayer" }.' }
  }),
  defineLayerCommand('isLayerVisible', 'Check whether a layer is currently displayed.', 'read'),
  defineLayerCommand('showLayer', 'Display a layer.'),
  defineLayerCommand('hideLayer', 'Hide a layer.'),
  defineLayerCommand('zoomToLayer', 'Zoom to the extent of a layer.'),
  defineLayerCommand('removeLayer', 'Remove a layer, typically one previously added with addLayer or addGeoJsonLayer.', 'destructive'),
  defineActivityCommand('addGeoJsonLayer', 'Add a new layer displaying GeoJSON data (a Feature or a FeatureCollection). ' +
    'Features can be styled using simplestyle-spec properties (e.g. "marker-color", "stroke", "fill").', 'write', {
    name: { type: 'string', minLength: 1, description: 'Name of the new layer, must be unique.' },
    geoJson: geoJsonProperty,
    description: { type: 'string', description: 'Optional description of the layer.' },
    zoom: { type: 'boolean', default: true, description: 'Zoom to the layer once added.' }
  }, ['name', 'geoJson']),
  defineActivityCommand('addLayer', 'Add a new layer of any type from its KDK layer definition, the one also used by the Kano iframe API, ' +
    'e.g. a GeoJSON file, a features service, a PMTiles dataset, a Kazarr dataset or a WMS/WMTS/TMS service. ' +
    'Use addGeoJsonLayer instead to display GeoJSON data given inline. Templates (lodash or JavaScript template syntax) are not allowed in the definition, use static values. The definition sets the Leaflet options of the 2D map ' +
    'in the "leaflet" property and the Cesium options of the 3D globe in the "cesium" property, e.g.: ' +
    'GeoJSON file { "name": "Sites", "leaflet": { "type": "geoJson", "source": "https://example.com/sites.geojson" } }, ' +
    'features service { "name": "Fires", "service": "firms", "leaflet": { "type": "geoJson", "realtime": true, "tiled": true } }, ' +
    'PMTiles { "name": "Roads", "leaflet": { "type": "pmtiles", "url": "https://example.com/roads.pmtiles", "dataLayer": "roads", "style": { "line": { "color": "red" } } } }, ' +
    'Kazarr { "name": "Temperature", "variables": [{ "name": "temperature", "unit": "degC", "chromajs": { "colors": "RdBu", "domain": [-20, 40] } }], ' +
    '"leaflet": { "type": "tiledMeshLayer", "opacity": 0.6, "kazarr": { "url": "https://kazarr.example.com", "dataset": "my-dataset", "variable": "temperature" } } }, ' +
    'WMS { "name": "Clouds", "leaflet": { "type": "tileLayer.wms", "source": "https://example.com/wms", "layers": "clouds", "format": "image/png", "transparent": true } }.', 'write', {
    layer: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Name of the new layer, must be unique.' },
        description: { type: 'string', description: 'Optional description of the layer.' },
        type: { type: 'string', enum: ['BaseLayer', 'OverlayLayer'], default: 'OverlayLayer', description: 'Base layers are exclusive backgrounds, overlay layers are displayed on top of them.' },
        leaflet: { type: 'object', description: 'Leaflet options of the layer on the 2D map, the "type" property giving the kind of layer.' },
        cesium: { type: 'object', description: 'Cesium options of the layer on the 3D globe, the "type" property giving the kind of layer.' }
      },
      required: ['name'],
      description: 'KDK layer definition.'
    },
    visible: { type: 'boolean', default: true, description: 'Display the layer once added.' }
  }, ['layer']),
  defineActivityCommand('updateLayer', 'Update the GeoJSON data of a layer previously added with addGeoJsonLayer.', 'write', {
    name: layerNameProperty,
    geoJson: geoJsonProperty,
    replace: { type: 'boolean', default: true, description: 'Replace all existing features (default) or merge with them.' }
  }, ['name', 'geoJson']),
  defineActivityCommand('zoomToBBox', 'Zoom to a bounding box.', 'write', {
    bbox: {
      type: 'array',
      items: { type: 'number' },
      minItems: 4,
      maxItems: 4,
      description: 'Bounding box as [minLongitude, minLatitude, maxLongitude, maxLatitude] in WGS84 degrees.'
    }
  }, ['bbox']),
  defineActivityCommand('center', 'Center on a location. Use zoomLevel for the 2D map and altitude (meters) for the 3D globe.', 'write', {
    longitude: { type: 'number', minimum: -180, maximum: 180, description: 'Longitude in WGS84 degrees.' },
    latitude: { type: 'number', minimum: -90, maximum: 90, description: 'Latitude in WGS84 degrees.' },
    zoomLevel: { type: 'number', minimum: 0, maximum: 22, description: '2D map zoom level, defaults to the current one.' },
    altitude: { type: 'number', exclusiveMinimum: 0, description: '3D globe camera altitude in meters, defaults to the current one.' }
  }, ['longitude', 'latitude']),
  defineActivityCommand('getCenter', 'Retrieve the current center: longitude, latitude and zoom level (2D map) or altitude (3D globe).', 'read'),
  defineActivityCommand('getBounds', 'Retrieve the current bounds as [[south, west], [north, east]] in WGS84 degrees.', 'read'),
  defineActivityCommand('loadContext', 'Restore a context (also called a view or project) saved in the catalog: ' +
    'it sets the extent and the displayed layers.', 'write', {
    context: { type: 'string', minLength: 1, description: 'Name or ID of the context.' }
  }, ['context']),
  defineTimeCommand('getCurrentTime', 'Retrieve the current time selected in Kano timeline, as an ISO 8601 UTC string.', 'read'),
  defineTimeCommand('setCurrentTime', 'Set the current time of Kano timeline, used by time-based layers (weather forecasts, observations, etc.). ' +
    'This stops realtime mode.', 'write', {
    time: { type: 'string', format: 'date-time', description: 'ISO 8601 date/time, e.g. 2026-11-21T12:00:00Z.' }
  }, ['time']),
  defineTimeCommand('isRealtime', 'Check whether realtime mode, in which the current time follows the actual time, is active.', 'read'),
  defineTimeCommand('startRealtime', 'Enable realtime mode, in which the current time follows the actual time.'),
  defineTimeCommand('stopRealtime', 'Disable realtime mode, the current time then stays fixed.')
]
