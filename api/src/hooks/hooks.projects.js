import _ from 'lodash'
import errors from '@feathersjs/errors'
import makeDebug from 'debug'
import common from 'feathers-hooks-common'
import { createObjectID } from '@kalisio/kdk/core.api.js'

const { iff, isNot, isProvider, disallow, some } = common
const { Forbidden, NotAuthenticated } = errors
const debug = makeDebug('kano:hooks:projects')

// Stateless tokens (ie not bound to a user) can be restricted to one or more projects
// through this claim, which is the stable identifier of a project (not its database ID) or a list of identifiers
export const PROJECT_CLAIM = 'project'
// Project tokens can also be granted read access to additional layers (ie not part of the projects) and related services
// through this claim, which is a list of layer names or IDs
export const LAYERS_CLAIM = 'layers'
// Catalog items that are not layers but are required to display a project
const PROJECT_CATALOG_TYPES = ['Category', 'Sublegend']

// Project layers and services are cached per token when the projects are first resolved
const projectLayersCache = new Map()
const listenedApps = new WeakSet()

// Remove cached entries targeting a project whenever it is updated so that changes are taken into account immediately
function listenToProjectChanges (app) {
  if (listenedApps.has(app)) return
  listenedApps.add(app)
  const projectsService = app.getService('projects')
  for (const event of ['updated', 'patched', 'removed']) {
    projectsService.on(event, project => {
      // Use the ID as the identifier might have been updated
      const projectId = _.get(project, '_id', '').toString()
      for (const [token, projectLayers] of projectLayersCache) {
        if (projectLayers.projectIds.includes(projectId)) projectLayersCache.delete(token)
      }
    })
  }
}

// Return the token payload if the given authentication params/result do not target any user, undefined otherwise
export function getStatelessTokenPayload (authentication = {}) {
  if (authentication.user) return
  return _.get(authentication, 'authentication.payload')
}

// Return the list of project identifiers targeted by a token payload, the claim can be a single identifier or a list
export function getProjectIdentifiers (payload) {
  return getClaimValues(payload, PROJECT_CLAIM)
}

// Return the list of additional layers granted by a token payload, the claim must be a list otherwise it is ignored
export function getTokenLayers (payload) {
  const layers = _.get(payload, LAYERS_CLAIM)
  return Array.isArray(layers) ? getClaimValues(payload, LAYERS_CLAIM) : []
}

function getClaimValues (payload, claim) {
  const values = _.castArray(_.get(payload, claim, []))
  return _.uniq(values.filter(value => _.isString(value) && !_.isEmpty(value)))
}

// Predicates
export function isAppService (hook) {
  // Built-in Feathers services like authentication do not have this function
  return typeof hook.service.getPath === 'function'
}

export function isStatelessToken (hook) {
  return !_.isNil(getStatelessTokenPayload(hook.params))
}

export function hasProjectClaim (hook) {
  return !_.isEmpty(getProjectIdentifiers(getStatelessTokenPayload(hook.params)))
}

export function isProjectToken (hook) {
  return isStatelessToken(hook) && hasProjectClaim(hook)
}

export function allowsStatelessProjectTokensOnly (hook) {
  return hook.app.get('allowStatelessProjectTokensOnly') === true
}

export function isReadOperation (hook) {
  return ['find', 'get'].includes(hook.method)
}

export function serviceIs (...names) {
  return hook => names.includes(hook.service.name)
}

export const isCatalogService = serviceIs('catalog')
export const isFeaturesService = serviceIs('features')
export const isProjectsService = serviceIs('projects')

export async function isLayerService (hook) {
  // Internal call, no provider so that it is not subject to authorisation
  const service = hook.service.name
  const result = await hook.app.getService('catalog').find({
    query: { $or: [{ service }, { probeService: service }], $limit: 0 }
  })
  return result.total > 0
}

export function isProjectLayerService (hook) {
  return _.get(hook, 'params.projectLayers.layerServices', new Set()).has(hook.service.name)
}

// Retrieve the layers and services a list of projects gives access to, as well as a list of additional layers (names or IDs)
export async function getProjectLayers (app, identifiers, additionalLayers = []) {
  // Internal calls, no provider so that they are not subject to authorisation
  const projects = await app.getService('projects').find({
    query: { identifier: { $in: identifiers } },
    paginate: false
  })
  // As identifier is not enforced to be unique we fail closed if any is ambiguous or cannot be found
  for (const identifier of identifiers) {
    const count = projects.filter(project => project.identifier === identifier).length
    if (count !== 1) {
      debug(`Found ${count} project(s) matching identifier ${identifier}`)
      return null
    }
  }
  // Layers are referenced by ID or name depending on if they are user-defined or built-in
  // Additional layers might be referenced by name or ID, unknown ones are simply ignored
  const layerRefs = _.flatMap(projects, project => project.layers || [])
    // Do not mix IDs with names as object IDs are converted in queries
    .concat(additionalLayers.map(layer => createObjectID(layer) ? { _id: layer } : { name: layer }))
  const ids = _.compact(layerRefs.map(layer => createObjectID(_.get(layer, '_id', '').toString())))
  const names = _.uniq(_.compact(layerRefs.map(layer => _.get(layer, 'name'))))
  const layers = await app.getService('catalog').find({
    query: {
      $or: [{ _id: { $in: ids } }, { name: { $in: names } }],
      $select: ['_id', 'name', 'service', 'probeService']
    },
    paginate: false
  })
  const projectLayers = {
    // Used to invalidate the cache when a project is updated
    projectIds: projects.map(project => project._id.toString()),
    // The catalog might be a remote service returning IDs as strings so that we convert them back
    layerIds: _.compact(layers.map(layer => createObjectID(layer._id.toString()))),
    layerServices: new Set(_.compact(_.flatMap(layers, layer => [layer.service, layer.probeService])))
  }
  debug(`Projects ${identifiers.join(', ')} and additional layers ${additionalLayers.join(', ')} give access to ${projectLayers.layerIds.length} layer(s) and services`, [...projectLayers.layerServices])
  return projectLayers
}

// Hooks
function hasId (ids, id) {
  return !_.isNil(id) && ids.some(item => item.toString() === id.toString())
}

// Add a condition to a find query.
// Must run after the authorise hook as it rewrites any top-level $or as $and, overwriting any existing $and.
function addQueryCondition (hook, condition) {
  const query = hook.params.query || {}
  const conditions = query.$and || []
  if (query.$or) conditions.push({ $or: query.$or })
  hook.params.query = Object.assign(_.omit(query, ['$or']), { $and: conditions.concat([condition]) })
}

// Check the item targeted by a get operation.
// The authorise hook already fetches it without taking the query into account so we get it from the result.
async function checkResult (hook, isAllowed) {
  let item = hook.result
  if (!item) item = await hook.service.get(hook.id, _.omit(hook.params, ['provider', 'query']))
  if (!isAllowed(item)) {
    throw new Forbidden(`You are not allowed to access ${hook.service.getPath()}/${hook.id} with this token`)
  }
  hook.result = item
}

export async function resolveProjectLayers (hook) {
  const token = _.get(hook.params, 'authentication.accessToken')
  listenToProjectChanges(hook.app)
  let projectLayers = projectLayersCache.get(token)
  if (!projectLayers) {
    const payload = getStatelessTokenPayload(hook.params)
    const identifiers = getProjectIdentifiers(payload)
    projectLayers = await getProjectLayers(hook.app, identifiers, getTokenLayers(payload))
    if (!projectLayers) throw new Forbidden(`Projects ${identifiers.join(', ')} cannot be resolved`)
    projectLayersCache.set(token, projectLayers)
  }
  hook.params.projectLayers = projectLayers
  return hook
}

export async function filterProjectCatalog (hook) {
  const { layerIds } = hook.params.projectLayers
  if (hook.method === 'find') {
    addQueryCondition(hook, { $or: [{ _id: { $in: layerIds } }, { type: { $in: PROJECT_CATALOG_TYPES } }] })
  } else {
    await checkResult(hook, item => hasId(layerIds, item._id) || PROJECT_CATALOG_TYPES.includes(item.type))
  }
  return hook
}

export async function filterProject (hook) {
  const { projectIds } = hook.params.projectLayers
  if (hook.method === 'find') {
    addQueryCondition(hook, { _id: { $in: projectIds.map(id => createObjectID(id)) } })
  } else {
    await checkResult(hook, item => hasId(projectIds, item._id))
  }
  return hook
}

export async function filterProjectFeatures (hook) {
  const { layerIds } = hook.params.projectLayers
  if (hook.method === 'find') {
    addQueryCondition(hook, { layer: { $in: layerIds } })
  } else {
    await checkResult(hook, item => hasId(layerIds, item.layer))
  }
  return hook
}

export function throwNotAuthenticated (message) {
  return hook => { throw new NotAuthenticated(message) }
}

// Composite hooks to be used as app hooks
// Reject stateless tokens without any project claim if required, should be run after authentication
export const rejectStatelessTokensWithoutProject = iff(isProvider('external'),
  iff(isAppService,
    iff(allowsStatelessProjectTokensOnly,
      iff(isStatelessToken,
        iff(isNot(hasProjectClaim), disallow())))))

// Project tokens are read-only on the services they give access to
const disallowWrites = iff(isNot(isReadOperation), disallow())

// Restrict catalog to project layers, should be run after project layers have been resolved
export const filterProjectCatalogAccess = iff(isCatalogService,
  [disallowWrites, filterProjectCatalog])

// Restrict projects to the targeted ones, should be run after project layers have been resolved
export const filterProjectAccess = iff(isProjectsService,
  [disallowWrites, filterProject])

// Restrict shared features service to project layers, should be run after project layers have been resolved
export const filterProjectFeaturesAccess = iff(isFeaturesService,
  [disallowWrites, filterProjectFeatures])

// Restrict layer services to project ones, should be run after project layers have been resolved
export const filterProjectLayerServicesAccess = iff(isNot(some(isCatalogService, isFeaturesService, isProjectsService)),
  iff(isProjectLayerService, disallowWrites)
    .else(iff(isLayerService, disallow())))

// Restrict access to projects, catalog and layer services according to project claim, should be run after authorisation
export const filterProjectTokenAccess = iff(isProvider('external'),
  iff(isAppService,
    iff(isProjectToken, [
      resolveProjectLayers,
      filterProjectCatalogAccess,
      filterProjectAccess,
      filterProjectFeaturesAccess,
      filterProjectLayerServicesAccess
    ])))

// Reject authentication with stateless tokens without any project claim if required, should be run after authentication create
export const rejectStatelessAuthenticationWithoutProject = iff(isProvider('external'),
  iff(allowsStatelessProjectTokensOnly,
    iff(hook => {
      const payload = getStatelessTokenPayload(hook.result)
      return !_.isNil(payload) && _.isEmpty(getProjectIdentifiers(payload))
    }, throwNotAuthenticated('A project is required for stateless tokens'))))
