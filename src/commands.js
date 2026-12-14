import _ from 'lodash'
import { reactive } from 'vue'
import { createCommandClient } from '@kalisio/feathers-commands/client'
import { SessionStorage } from '@kalisio/kdk/core.client'
import { sanitizeFeature } from '@kalisio/kdk/map.common'
import { executeRemoteCommand } from './utils'

// Layer properties returned to command senders, internal ones (eg Leaflet objects) are skipped
const LAYER_PROPERTIES = ['name', 'label', 'description', 'type', 'scope', 'category', 'tags', 'isDisabled']

// Execute a method on an activity (map, globe or time), like the iframe API does
function callActivity (activity, method, args = []) {
  return executeRemoteCommand({ activity, command: method, args })
}

// Lodash template delimiters, all of them evaluating code: <% %>, <%= %>, <%- %> and ES ${ }
const TEMPLATE_DELIMITERS = ['<%', '${']

// Path of the first string containing a template in a value, eg 'layer.leaflet.style.line.color', null if none.
// KDK evaluates the templates of layer definitions, eg in styles, tooltips or processors, as code in the browser,
// so that layer definitions given by AI agents, which might have been fed with malicious content, must not contain any.
function findTemplate (value, path = []) {
  if (_.isString(value)) {
    return _.some(TEMPLATE_DELIMITERS, delimiter => value.includes(delimiter)) ? _.join(path, '.') : null
  }
  if (!_.isObject(value)) return null
  for (const [key, childValue] of Object.entries(value)) {
    const templatePath = findTemplate(childValue, _.concat(path, key))
    if (templatePath) return templatePath
  }
  return null
}

// GeoJSON data given by AI agents is checked and sanitized: KDK merges the root properties of a FeatureCollection
// into the layer definition, eg leaflet options, which must not contain templates as for addLayer,
// while the tooltip and popup settings of features are sanitized as when stored by the API.
function sanitizeGeoJson (geoJson) {
  if (geoJson.type === 'Feature') return sanitizeFeature(geoJson)
  const templatePath = findTemplate(_.omit(geoJson, ['features']), ['geoJson'])
  if (templatePath) throw new Error(`GeoJSON data cannot contain templates (<% %> or \${ }) outside of features, found one in ${templatePath}`)
  return _.assign({}, geoJson, { features: _.map(geoJson.features, feature => sanitizeFeature(feature)) })
}

function executeLayerCommand (method) {
  return async (input) => {
    await callActivity(input.activity, method, [input.name])
    return { name: input.name }
  }
}

function executeRealtimeCommand (method) {
  return async () => {
    await callActivity('time', method)
    return { realtime: Boolean(await callActivity('time', 'isRealtime')) }
  }
}

// Executors of the commands declared in common/commands.mjs, indexed by command name, ie the activity method name.
// Inputs are validated and defaults applied before execution.
export const commandExecutors = {
  switchActivity: async (input) => {
    await executeRemoteCommand({ activity: input.activity, route: true })
    return { activity: input.activity }
  },
  getLayers: async (input) => {
    const layers = await callActivity(input.activity, 'getLayers', [input.filter || {}])
    return _.map(layers, layer => _.pick(layer, LAYER_PROPERTIES))
  },
  isLayerVisible: async (input) => {
    const isVisible = await callActivity(input.activity, 'isLayerVisible', [input.name])
    return { name: input.name, visible: Boolean(isVisible) }
  },
  showLayer: executeLayerCommand('showLayer'),
  hideLayer: executeLayerCommand('hideLayer'),
  zoomToLayer: executeLayerCommand('zoomToLayer'),
  removeLayer: executeLayerCommand('removeLayer'),
  addGeoJsonLayer: async (input) => {
    const layerSpecification = _.pick(input, ['name', 'description'])
    await callActivity(input.activity, 'addGeoJsonLayer', [layerSpecification, sanitizeGeoJson(input.geoJson), input.zoom])
    return { name: input.name }
  },
  addLayer: async (input) => {
    const templatePath = findTemplate(input.layer, ['layer'])
    if (templatePath) throw new Error(`Layer definitions cannot contain templates (<% %> or \${ }), found one in ${templatePath}`)
    // Same defaults as layers generated from GeoJSON data, eg so that the user can remove it
    const layer = _.defaults({}, input.layer, { type: 'OverlayLayer', scope: 'user' })
    // The activity silently ignores a layer whose name is already used
    if (await callActivity(input.activity, 'hasLayer', [layer.name])) throw new Error(`Layer ${layer.name} already exists`)
    await callActivity(input.activity, 'addLayer', [layer])
    if (input.visible) await callActivity(input.activity, 'showLayer', [layer.name])
    return { name: layer.name }
  },
  updateLayer: async (input) => {
    await callActivity(input.activity, 'updateLayer', [input.name, sanitizeGeoJson(input.geoJson), { replace: input.replace }])
    return { name: input.name }
  },
  zoomToBBox: async (input) => {
    await callActivity(input.activity, 'zoomToBBox', [input.bbox])
    return { bbox: input.bbox }
  },
  center: async (input) => {
    const args = [input.longitude, input.latitude]
    const zoom = (input.activity === 'globe' ? input.altitude : input.zoomLevel)
    if (!_.isNil(zoom)) args.push(zoom)
    await callActivity(input.activity, 'center', args)
    return _.pick(input, ['longitude', 'latitude'])
  },
  getCenter: (input) => callActivity(input.activity, 'getCenter'),
  getBounds: (input) => callActivity(input.activity, 'getBounds'),
  loadContext: async (input) => {
    const context = await callActivity(input.activity, 'loadContext', [input.context])
    return { name: _.get(context, 'name'), id: _.get(context, '_id') }
  },
  getCurrentTime: async () => ({ time: await callActivity('time', 'getCurrentTime') }),
  setCurrentTime: async (input) => {
    await callActivity('time', 'setCurrentTime', [input.time])
    return { time: input.time }
  },
  isRealtime: async () => ({ realtime: Boolean(await callActivity('time', 'isRealtime')) }),
  startRealtime: executeRealtimeCommand('startRealtime'),
  stopRealtime: executeRealtimeCommand('stopRealtime')
}

export async function executeCommand (descriptor, input) {
  const executor = commandExecutors[descriptor.name]
  if (!executor) throw new Error(`Command ${descriptor.name} cannot be executed by this client`)
  return executor(input)
}

// This browser window registered to execute the client commands of the user, see setupCommandClient()
let commandClient = null
// Reactive state of the window, target being true when the window is the one driven by AI agents
export const commandClientState = reactive({ target: false })

// Register this window to execute the client commands of the user whenever it is authenticated, eg on login or reconnection.
// The window becomes the target of the commands, ie the window driven by AI agents, when opened, the user can then choose another one.
// It keeps its ID when reloaded as it is stored in the session storage of the KDK, which prefixes keys with the application slug.
export function setupCommandClient (api, options = {}) {
  commandClient = createCommandClient(api.getService('command-clients'), {
    storage: {
      getItem: (key) => SessionStorage.get(key, null),
      setItem: (key, value) => SessionStorage.set(key, value)
    },
    onTargetChanged: (isTarget) => { commandClientState.target = isTarget },
    logger: options.logger
  })
  api.on('login', () => commandClient.register())
  return commandClient
}

// Make this window the target of the commands of the user
export async function makeCommandClientTarget () {
  if (commandClient) await commandClient.makeTarget()
}
