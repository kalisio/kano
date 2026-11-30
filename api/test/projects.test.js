import _ from 'lodash'
import fs from 'fs-extra'
import path from 'path'
import { fileURLToPath } from 'url'
import { setTimeout as delay } from 'timers/promises'
import express from '@feathersjs/express'
import feathers from '@feathersjs/client'
import io from 'socket.io-client'
import chai, { util, expect, assert } from 'chai'
import chailint from 'chai-lint'
import { createServer, runServer } from '../src/server.js'
import { createServer as createKatalogServer } from '../../../service-ekosystem/packages/service-katalog/src/server.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Fast cote settings so feathers-distributed discovers services quickly in tests
const distributionConfig = {
  cote: { helloInterval: 2000, checkInterval: 4000, nodeTimeout: 5000, masterTimeout: 6000 },
  publicationDelay: 3000
}

async function waitForService (app, name, timeout = 25000, interval = 500) {
  const deadline = Date.now() + timeout
  let service = app.getService(name)
  while (!service && Date.now() < deadline) {
    await delay(interval)
    service = app.getService(name)
  }
  return service
}

describe('project tokens', () => {
  let server, expressServer, app, katalogServer, katalogApp
  let catalogService, projectsService, featuresService, userService
  let telerayLayer, osmLayer, projectLayer, homonymLayer, projectFeature, otherFeature, telerayProject, osmProject
  let noProjectToken, emptyProjectsToken, telerayToken, osmToken, unknownProjectToken, multipleProjectsToken, partlyUnknownProjectsToken, layersToken, invalidLayersToken
  const sockets = []

  function createClient () {
    const client = feathers()
    const socket = io(app.get('domain'), {
      transports: ['websocket'],
      path: app.get('apiPath') + 'ws'
    })
    sockets.push(socket)
    client.configure(feathers.socketio(socket))
    client.configure(feathers.authentication({ path: app.get('apiPath') + '/authentication' }))
    return client
  }
  async function createAuthenticatedClient (accessToken) {
    const client = createClient()
    await client.authenticate({ strategy: 'jwt', accessToken })
    return client
  }
  function clientService (client, name) {
    return client.service(app.get('apiPath') + '/' + name)
  }
  function restFind (name, token) {
    return globalThis.fetch(`${app.get('domain')}${app.get('apiPath')}/${name}`, { headers: { Authorization: `Bearer ${token}` } })
  }
  async function expectError (promise, names) {
    try {
      await promise
    } catch (error) {
      expect(error).toExist()
      expect(names).to.include(error.name)
      return
    }
    assert.fail(`operation should raise one of ${names.join(', ')}`)
  }
  function getFeatures (response) {
    return response.features || response.data || response
  }

  before(() => {
    chailint(chai, util)
  })

  it('initialize the servers', async () => {
    server = createServer()
    expressServer = await runServer(server)
    app = server.app
    projectsService = app.getService('projects')
    expect(projectsService).toExist()
    featuresService = app.getService('features')
    expect(featuresService).toExist()
    userService = app.getService('users')
    expect(userService).toExist()
    // Both servers run in the same process, so katalog inherits the kano test configuration
    katalogServer = await createKatalogServer({
      port: 9101,
      db: { adapter: 'mongodb', url: 'mongodb://127.0.0.1:27017/katalog-projects-test' },
      authentication: null,
      distribution: Object.assign({
        key: 'katalog',
        authentication: false,
        services: () => true,
        remoteServices: () => false,
        distributedMethods: ['find', 'get', 'create', 'update', 'patch', 'remove'],
        distributedEvents: ['created', 'updated', 'patched', 'removed'],
        middlewares: { after: express.errorHandler() }
      }, distributionConfig)
    })
    katalogApp = katalogServer.app
    catalogService = await waitForService(app, 'catalog')
    expect(catalogService).toExist()
  }).timeout(40000)

  it('creates projects, layers and tokens', async () => {
    const layers = await catalogService.find({ query: {}, paginate: false })
    telerayLayer = _.find(layers, { name: 'Layers.TELERAY' })
    osmLayer = _.find(layers, { name: 'Layers.OSM_BRIGHT' })
    expect(telerayLayer).toExist()
    expect(osmLayer).toExist()
    expect(await waitForService(app, telerayLayer.service)).toExist()
    expect(await waitForService(app, telerayLayer.probeService)).toExist()
    // User-defined layer stored in the shared features service
    projectLayer = await catalogService.create({ name: 'Project Layer', type: 'OverlayLayer', service: 'features' })
    // As names are not unique, layer with the same name as a project layer referenced by ID, thus not part of the project
    homonymLayer = await catalogService.create({ name: projectLayer.name, type: 'BaseLayer' })
    projectFeature = await featuresService.create({ type: 'Feature', geometry: { type: 'Point', coordinates: [1, 43] }, properties: {}, layer: projectLayer._id })
    otherFeature = await featuresService.create({ type: 'Feature', geometry: { type: 'Point', coordinates: [2, 44] }, properties: {}, layer: osmLayer._id })
    // Built-in layers are referenced by name, user-defined ones by ID
    telerayProject = await projectsService.create({
      name: 'Teleray test',
      identifier: 'teleray-test',
      layers: [{ name: telerayLayer.name }, { _id: projectLayer._id }]
    })
    osmProject = await projectsService.create({
      name: 'OSM test',
      identifier: 'osm-test',
      layers: [{ name: osmLayer.name }]
    })
    const authenticationService = app.getService('authentication')
    noProjectToken = await authenticationService.createAccessToken({ appId: 'test-app' })
    telerayToken = await authenticationService.createAccessToken({ appId: 'test-app', project: 'teleray-test' })
    osmToken = await authenticationService.createAccessToken({ appId: 'test-app', project: 'osm-test' })
    unknownProjectToken = await authenticationService.createAccessToken({ appId: 'test-app', project: 'unknown' })
    // The claim can also target a list of projects
    emptyProjectsToken = await authenticationService.createAccessToken({ appId: 'test-app', project: [] })
    multipleProjectsToken = await authenticationService.createAccessToken({ appId: 'test-app', project: ['teleray-test', 'osm-test'] })
    partlyUnknownProjectsToken = await authenticationService.createAccessToken({ appId: 'test-app', project: ['teleray-test', 'unknown'] })
    // Additional layers can be granted by name or ID, unknown ones are ignored
    layersToken = await authenticationService.createAccessToken({
      appId: 'test-app', project: 'osm-test', layers: [telerayLayer.name, projectLayer._id.toString(), 'Layers.UNKNOWN']
    })
    // Layers must be a list
    invalidLayersToken = await authenticationService.createAccessToken({ appId: 'test-app', project: 'osm-test', layers: telerayLayer.name })
  }).timeout(30000)

  it('rejects stateless tokens without project by default', async () => {
    expect(app.get('allowStatelessProjectTokensOnly')).to.equal(true)
    for (const token of [noProjectToken, emptyProjectsToken]) {
      const response = await restFind('catalog', token)
      expect(response.status).to.equal(405)
      await expectError(createAuthenticatedClient(token), ['NotAuthenticated'])
    }
  }).timeout(5000)

  it('accepts stateless tokens without project when not required', async () => {
    app.set('allowStatelessProjectTokensOnly', false)
    try {
      const response = await restFind('catalog', noProjectToken)
      expect(response.status).to.equal(200)
      expect((await response.json()).data.length).to.equal(4)
      const client = await createAuthenticatedClient(noProjectToken)
      const layers = await clientService(client, 'catalog').find({ query: {} })
      expect(layers.data.length).to.equal(4)
    } finally {
      app.set('allowStatelessProjectTokensOnly', true)
    }
  }).timeout(5000)

  it('users are not affected', async () => {
    const user = await userService.create({ email: 'test-token-user@test.org', password: 'Pass;word1', name: 'test-token-user' })
    const client = createClient()
    await client.authenticate({ strategy: 'local', email: 'test-token-user@test.org', password: 'Pass;word1' })
    const layers = await clientService(client, 'catalog').find({ query: {} })
    expect(layers.data.length).to.equal(4)
    await userService.remove(user._id)
  }).timeout(5000)

  it('project tokens can only read project layers in catalog', async () => {
    const client = await createAuthenticatedClient(telerayToken)
    const catalog = clientService(client, 'catalog')
    let layers = await catalog.find({ query: {} })
    expect(_.map(layers.data, 'name').sort()).to.deep.equal(['Layers.TELERAY', 'Project Layer'])
    expect(layers.total).to.equal(2)
    // Homonym layers not part of the project are filtered out
    expect(_.map(layers.data, layer => layer._id.toString())).to.not.include(homonymLayer._id.toString())
    await expectError(catalog.get(homonymLayer._id.toString()), ['Forbidden'])
    // Similar to the query issued by clients to retrieve project layers, it must be combined with the project filter
    layers = await catalog.find({ query: { $or: [{ _id: { $in: [osmLayer._id, projectLayer._id] } }, { name: { $in: [osmLayer.name, telerayLayer.name] } }] } })
    expect(_.map(layers.data, 'name').sort()).to.deep.equal(['Layers.TELERAY', 'Project Layer'])
    // Categories and sublegends are required to display the project
    await catalog.find({ query: { type: 'Category' } })
    await catalog.find({ query: { type: 'Sublegend' } })
    const layer = await catalog.get(telerayLayer._id.toString())
    expect(layer.name).to.equal('Layers.TELERAY')
    await expectError(catalog.get(osmLayer._id.toString()), ['Forbidden'])
    // Also through REST
    const response = await restFind('catalog', telerayToken)
    expect(response.status).to.equal(200)
    expect((await response.json()).data.length).to.equal(2)
  }).timeout(5000)

  it('project tokens can only read project layer services', async () => {
    const telerayClient = await createAuthenticatedClient(telerayToken)
    await clientService(telerayClient, telerayLayer.probeService).find({ query: {} })
    await clientService(telerayClient, telerayLayer.service).find({ query: {} })
    const osmClient = await createAuthenticatedClient(osmToken)
    await expectError(clientService(osmClient, telerayLayer.probeService).find({ query: {} }), ['MethodNotAllowed'])
    await expectError(clientService(osmClient, telerayLayer.service).find({ query: {} }), ['MethodNotAllowed'])
    // Shared features service is filtered by layer
    const features = clientService(telerayClient, 'features')
    const response = await features.find({ query: {} })
    expect(_.map(getFeatures(response), feature => feature._id.toString())).to.deep.equal([projectFeature._id.toString()])
    const feature = await features.get(projectFeature._id.toString())
    expect(feature._id.toString()).to.equal(projectFeature._id.toString())
    await expectError(features.get(otherFeature._id.toString()), ['Forbidden'])
    const osmFeatures = await clientService(osmClient, 'features').find({ query: {} })
    expect(_.map(getFeatures(osmFeatures), feature => feature._id.toString())).to.deep.equal([otherFeature._id.toString()])
  }).timeout(5000)

  it('project tokens follow project updates', async () => {
    const client = await createAuthenticatedClient(telerayToken)
    const catalog = clientService(client, 'catalog')
    await expectError(catalog.get(osmLayer._id.toString()), ['Forbidden'])
    // Resolve another project then update it in database without raising any event,
    // its cached layers should be kept when updating the first project
    const osmCatalog = clientService(await createAuthenticatedClient(osmToken), 'catalog')
    await osmCatalog.find({ query: {} })
    await projectsService.Model.updateOne({ _id: osmProject._id }, { $set: { layers: [] } })
    await projectsService.patch(telerayProject._id, { layers: telerayProject.layers.concat([{ name: osmLayer.name }]) })
    expect((await osmCatalog.get(osmLayer._id.toString())).name).to.equal('Layers.OSM_BRIGHT')
    const layer = await catalog.get(osmLayer._id.toString())
    expect(layer.name).to.equal('Layers.OSM_BRIGHT')
    await projectsService.patch(telerayProject._id, { layers: telerayProject.layers })
    await expectError(catalog.get(osmLayer._id.toString()), ['Forbidden'])
    // Raising an event for the other project should now update its cached layers
    await projectsService.patch(osmProject._id, { name: osmProject.name })
    await expectError(osmCatalog.get(osmLayer._id.toString()), ['Forbidden'])
    await projectsService.patch(osmProject._id, { layers: osmProject.layers })
    expect((await osmCatalog.get(osmLayer._id.toString())).name).to.equal('Layers.OSM_BRIGHT')
  }).timeout(5000)

  it('project tokens can target multiple projects', async () => {
    const client = await createAuthenticatedClient(multipleProjectsToken)
    const catalog = clientService(client, 'catalog')
    const layers = await catalog.find({ query: {} })
    expect(_.map(layers.data, 'name').sort()).to.deep.equal(['Layers.OSM_BRIGHT', 'Layers.TELERAY', 'Project Layer'])
    await expectError(catalog.get(homonymLayer._id.toString()), ['Forbidden'])
    await clientService(client, telerayLayer.probeService).find({ query: {} })
    const features = await clientService(client, 'features').find({ query: {} })
    expect(_.map(getFeatures(features), feature => feature._id.toString()).sort())
      .to.deep.equal([projectFeature._id.toString(), otherFeature._id.toString()].sort())
    // Updating any of the projects is taken into account
    await projectsService.patch(osmProject._id, { layers: [] })
    await expectError(catalog.get(osmLayer._id.toString()), ['Forbidden'])
    await projectsService.patch(osmProject._id, { layers: osmProject.layers })
    expect((await catalog.get(osmLayer._id.toString())).name).to.equal('Layers.OSM_BRIGHT')
    // As soon as one of the projects cannot be resolved the token gives access to nothing
    const partlyUnknownClient = await createAuthenticatedClient(partlyUnknownProjectsToken)
    await expectError(clientService(partlyUnknownClient, 'catalog').find({ query: {} }), ['Forbidden'])
  }).timeout(5000)

  it('project tokens can read additional layers', async () => {
    const client = await createAuthenticatedClient(layersToken)
    const layers = await clientService(client, 'catalog').find({ query: {} })
    expect(_.map(layers.data, 'name').sort()).to.deep.equal(['Layers.OSM_BRIGHT', 'Layers.TELERAY', 'Project Layer'])
    // Homonym of a layer granted by ID is not
    await expectError(clientService(client, 'catalog').get(homonymLayer._id.toString()), ['Forbidden'])
    await clientService(client, telerayLayer.service).find({ query: {} })
    await clientService(client, telerayLayer.probeService).find({ query: {} })
    await expectError(clientService(client, telerayLayer.probeService).create({}), ['Forbidden', 'MethodNotAllowed'])
    const features = await clientService(client, 'features').find({ query: {} })
    expect(_.map(getFeatures(features), feature => feature._id.toString()).sort())
      .to.deep.equal([projectFeature._id.toString(), otherFeature._id.toString()].sort())
    // It does not give access to other projects
    const projects = await clientService(client, 'projects').find({ query: {} })
    expect(_.map(projects.data, 'identifier')).to.deep.equal(['osm-test'])
    // A claim which is not a list is ignored
    const invalidClient = await createAuthenticatedClient(invalidLayersToken)
    await expectError(clientService(invalidClient, telerayLayer.probeService).find({ query: {} }), ['MethodNotAllowed'])
  }).timeout(5000)

  it('project tokens cannot write catalog and layer services', async () => {
    const client = await createAuthenticatedClient(telerayToken)
    await expectError(clientService(client, 'catalog').create({ name: 'New Layer', type: 'OverlayLayer' }), ['Forbidden', 'MethodNotAllowed'])
    await expectError(clientService(client, 'catalog').patch(projectLayer._id.toString(), { name: 'Renamed' }), ['Forbidden', 'MethodNotAllowed'])
    await expectError(clientService(client, telerayLayer.probeService).create({}), ['Forbidden', 'MethodNotAllowed'])
    await expectError(clientService(client, 'features').remove(projectFeature._id.toString()), ['Forbidden', 'MethodNotAllowed'])
  }).timeout(5000)

  it('unknown project tokens cannot read catalog and layer services', async () => {
    const client = await createAuthenticatedClient(unknownProjectToken)
    await expectError(clientService(client, 'catalog').find({ query: {} }), ['Forbidden'])
    await expectError(clientService(client, telerayLayer.probeService).find({ query: {} }), ['Forbidden'])
    await expectError(clientService(client, 'features').find({ query: {} }), ['Forbidden'])
  }).timeout(5000)

  it('project tokens can only read targeted projects', async () => {
    const client = await createAuthenticatedClient(telerayToken)
    const projects = clientService(client, 'projects')
    let response = await projects.find({ query: {} })
    expect(_.map(response.data, 'identifier')).to.deep.equal(['teleray-test'])
    // Also when explicitly targeting other projects
    response = await projects.find({ query: { identifier: { $in: ['teleray-test', 'osm-test'] } } })
    expect(_.map(response.data, 'identifier')).to.deep.equal(['teleray-test'])
    expect((await projects.get(telerayProject._id.toString())).identifier).to.equal('teleray-test')
    await expectError(projects.get(osmProject._id.toString()), ['Forbidden'])
    await expectError(projects.patch(telerayProject._id.toString(), { name: 'Renamed' }), ['Forbidden', 'MethodNotAllowed'])
    // Through REST as well
    const restResponse = await restFind('projects', telerayToken)
    expect(_.map((await restResponse.json()).data, 'identifier')).to.deep.equal(['teleray-test'])
    // Tokens targeting multiple projects can read all of them
    const multipleClient = await createAuthenticatedClient(multipleProjectsToken)
    response = await clientService(multipleClient, 'projects').find({ query: {} })
    expect(_.map(response.data, 'identifier').sort()).to.deep.equal(['osm-test', 'teleray-test'])
  }).timeout(5000)

  it('removes projects, layers and features', async () => {
    await projectsService.remove(telerayProject._id)
    await projectsService.remove(osmProject._id)
    await featuresService.remove(projectFeature._id)
    await featuresService.remove(otherFeature._id)
    await catalogService.remove(projectLayer._id)
    await catalogService.remove(homonymLayer._id)
    const layers = await catalogService.find({ query: {}, paginate: false })
    expect(layers.length).to.equal(2)
  }).timeout(5000)

  after(async () => {
    sockets.forEach(socket => socket.disconnect())
    if (expressServer) await expressServer.close()
    fs.emptyDirSync(path.join(__dirname, 'logs'))
    if (app) {
      await app.db.instance.dropDatabase()
      if (app.db.db('data')) await app.db.db('data').dropDatabase()
      await app.db.disconnect()
    }
    if (katalogServer) await katalogServer.close()
    if (katalogApp) {
      await katalogApp.db.instance.dropDatabase()
      await katalogApp.db.disconnect()
    }
  })
})
