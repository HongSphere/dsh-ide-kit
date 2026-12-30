import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

import { hasNestedQuantifier } from '../src/regex-guard.js'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function loadModule(extra) {
  /** @type {any} */
  let captured
  const sandbox = {
    window: { __ModuleLoader__: { load(spec) { captured = spec } } },
    URLSearchParams,
    ...(extra || {}),
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(captured, 'the loader must receive one module')
  assert.equal(captured.id, 'dsh-ide-kit')
  assert.equal(typeof captured.factory, 'function')
  return captured
}

/** A React stand-in with real state, so a re-render after effects shows loaded data. */
function statefulReact() {
  const states = []
  const refs = []
  let cursor = 0
  return {
    /** Reset the hook cursor before invoking a component. */
    begin() { cursor = 0 },
    createElement(type, props, ...children) {
      return { type, props, children }
    },
    useState(initial) {
      const index = cursor++
      if (index >= states.length) states[index] = initial
      return [states[index], value => {
        states[index] = typeof value === 'function' ? value(states[index]) : value
      }]
    },
    useEffect(callback) { callback() },
    useRef(initial) {
      const index = cursor++
      if (!(index in refs)) refs[index] = { current: initial }
      return refs[index]
    },
    useMemo(factory) { return factory() },
  }
}

/** A React stand-in that records elements instead of rendering them. */
function recordingReact() {
  return {
    createElement(type, props, ...children) {
      return { type, props, children }
    },
    useState(initial) { return [initial, function () {}] },
    useEffect() {},
    useRef(initial) { return { current: initial } },
    useMemo(factory) { return factory() },
  }
}

/** Host answers for one loaded session: a repository on `main` with one other branch. */
const statusFetch = async route => {
  const url = String(route)
  const data = url.includes('/status')
    ? {
      repository: '/repo/dsh-ide', branch: { head: 'main' }, writeAllowed: true,
      staged: [], unstaged: [], untracked: [], conflicts: [],
    }
    : url.includes('/branches')
      ? { branches: [{ name: 'main' }, { name: 'feature/x' }] }
      : url.includes('/log') ? { commits: [] } : { files: [] }
  return { status: 200, json: async () => ({ ok: true, data }) }
}

test('client artifact registers the right-sidebar tab type, its body and the main panel', () => {
  const captured = loadModule()
  const module = captured.factory(function (specifier) {
    if (specifier === 'react') return recordingReact()
    throw new Error('unexpected require: ' + specifier)
  })

  assert.equal(typeof module.apply, 'function')
  // The registry is an inject dependency, so Cordis activates this plugin only
  // once the right Sidebar is up: a cold start cannot fall back to another entry.
  assert.deepEqual(Array.from(module.inject), ['slots', 'sidebarRightTabs'])

  const registrations = []
  const injected = []
  const types = []
  const ctx = {
    effect(callback) { return callback() },
    sidebarRightTabs: {
      register(definition) {
        types.push(definition)
        return function () {}
      },
    },
    slots: {
      inject(name, callback) {
        injected.push(name)
        return callback()
      },
      register(options, component) {
        registrations.push({ options, component })
        return function () {}
      },
    },
  }
  module.apply(ctx)

  // The entry lives on the right Sidebar's guide page; no left-sidebar or header entry is added.
  assert.deepEqual(injected, ['sidebar.right.pane.tab', 'main'])
  assert.equal(registrations.length, 2)
  assert.equal(registrations[0].options.name, 'sidebar.right.pane.tab')
  assert.equal(registrations[0].options.key, 'dsh-ide-kit')
  assert.equal(typeof registrations[0].component, 'function')
  assert.equal(registrations[1].options.name, 'main')
  assert.equal(registrations[1].options.key, 'dsh-ide-kit')
  assert.equal(typeof registrations[1].component, 'function')

  assert.equal(types.length, 1)
  const definition = types[0]
  assert.equal(definition.id, 'dsh-ide-kit')
  assert.equal(definition.kind, 'dsh-ide-kit')
  assert.equal(definition.title('sidebar://dsh-ide-kit'), 'IDE')
  assert.equal(definition.guide.length, 1)
  assert.equal(definition.guide[0].id, 'open')
  assert.equal(typeof definition.guide[0].order, 'number')
  assert.equal(definition.guide[0].title(), 'IDE')
  assert.equal(typeof definition.guide[0].description(), 'string')
  assert.equal(typeof definition.guide[0].icon, 'function')
})

test('the right-sidebar tab body renders the compact panel and closes through the tab actions', () => {
  const captured = loadModule()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return recordingReact()
    throw new Error('unexpected require: ' + specifier)
  })

  let tabBody
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: { register() { return function () {} } },
    slots: {
      inject(_name, callback) { return callback() },
      register(options, component) {
        if (options.name === 'sidebar.right.pane.tab') tabBody = component
        return function () {}
      },
    },
  })
  assert.equal(typeof tabBody, 'function')

  let closed = false
  const tree = tabBody({
    sessionId: 'session-1',
    useTabInfo: () => ({ tab: { actions: { close() { closed = true } } } }),
  })
  assert.equal(tree.props.compact, true)
  assert.equal(tree.props.sessionId, 'session-1')
  assert.equal(typeof tree.props.onOpenMain, 'function')
  tree.props.onBack()
  assert.equal(closed, true)

  const panel = tree.type(tree.props)
  assert.equal(panel.type, 'div')
  assert.equal(panel.props.className, 'dsh-ide-kit-panel dsh-ide-kit-panel-compact')
})

test('a registry that refuses the tab body falls back to the left entry and leaves no dangling type', () => {
  const captured = loadModule()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return recordingReact()
    throw new Error('unexpected require: ' + specifier)
  })

  const registrations = []
  const injected = []
  let disposed = false
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: {
      register() {
        // The type was accepted; the disposer must run when the body fails.
        return function () { disposed = true }
      },
    },
    slots: {
      inject(name, callback) {
        injected.push(name)
        if (name === 'sidebar.right.pane.tab') throw new Error('slot refused')
        return callback()
      },
      register(options, component) {
        registrations.push({ options, component })
        return function () {}
      },
    },
  })

  assert.equal(disposed, true, 'the tab type must be withdrawn again')
  assert.deepEqual(injected, ['sidebar.right.pane.tab', 'sidebar.panellist', 'conversation.session.header.actions', 'main'])
  assert.equal(registrations.length, 3)
  assert.equal(registrations[0].options.name, 'sidebar.panellist')
  assert.equal(registrations[0].options.id, 'dsh-ide-kit')
  assert.equal(typeof registrations[0].options.label, 'string')
  assert.equal(registrations[1].options.name, 'conversation.session.header.actions')
  assert.equal(registrations[1].options.id, 'dsh-ide-kit-open')
  assert.equal(registrations[2].options.name, 'main')
  assert.equal(registrations[2].options.key, 'dsh-ide-kit')
  for (const registration of registrations) assert.equal(typeof registration.component, 'function')
})

test('client panel renders a no-session hint without calling the host', () => {
  const captured = loadModule()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return recordingReact()
    throw new Error('unexpected require')
  })
  let mainComponent
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: { register() { return function () {} } },
    slots: {
      inject(_name, callback) { callback() },
      register(options, component) {
        if (options.name === 'main') mainComponent = component
        return function () {}
      },
    },
  })
  const wrapper = mainComponent({})
  const tree = wrapper.type(wrapper.props)
  assert.equal(tree.type, 'div')
  assert.equal(tree.props.className, 'dsh-ide-kit-panel')
  const texts = []
  const walk = node => {
    if (node === null || node === undefined) return
    if (typeof node === 'string') { texts.push(node); return }
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.children) node.children.forEach(walk)
  }
  walk(tree)
  assert.ok(texts.some(text => text.includes('打开或新建一个会话')))
})

test('the branch picker is the themed dropdown, not a native select', async () => {
  const captured = loadModule({ fetch: statusFetch })
  const React = statefulReact()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React
    if (specifier === 'react-dom') return { createPortal: () => null }
    throw new Error('unexpected require: ' + specifier)
  })

  let mainComponent
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: { register() { return function () {} } },
    slots: {
      inject(_name, callback) { return callback() },
      register(options, component) {
        if (options.name === 'main') mainComponent = component
        return function () {}
      },
    },
  })

  const props = { useSessions: () => 'session-1' }
  React.begin()
  mainComponent(props).type(mainComponent(props).props)
  // Let the panel's initial status, branch, history and file requests settle.
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  React.begin()
  const tree = mainComponent(props).type(mainComponent(props).props)

  const selects = []
  const dropdowns = []
  const byClass = {}
  const walk = node => {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (typeof node !== 'object') return
    if (node.type === 'select') selects.push(node)
    if (node.props && Array.isArray(node.props.options) && typeof node.props.onChange === 'function') dropdowns.push(node)
    if (node.props && typeof node.props.className === 'string') byClass[node.props.className] = node
    if (node.children) node.children.forEach(walk)
  }
  walk(tree)

  assert.equal(selects.length, 0, 'no native select may remain in the panel')
  const branchPicker = dropdowns.find(node => node.props.ariaLabel === '切换分支')
  assert.ok(branchPicker, 'the header must render a branch dropdown')
  assert.equal(branchPicker.props.value, 'main')
  assert.deepEqual(branchPicker.props.options.map(option => option.label), ['main', 'feature/x'])
  assert.equal(branchPicker.props.options[0].badge, '当前')
  assert.equal(branchPicker.props.options[1].badge, undefined)

  // The Git activity opens source control in the side panel, not in a right-hand column.
  const activity = byClass['dsh-ide-kit-activity']
  assert.ok(activity && activity.children.length === 3, 'the activity bar must offer files, search and source control')
  activity.children[2].props.onClick()
  React.begin()
  const gitTree = mainComponent(props).type(mainComponent(props).props)
  const gitNodes = []
  const walkGit = node => {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) { node.forEach(walkGit); return }
    if (typeof node !== 'object') return
    if (node.props && typeof node.props.className === 'string') gitNodes.push(node)
    if (node.children) node.children.forEach(walkGit)
  }
  walkGit(gitTree)
  const hasClass = (node, name) => String(node.props.className).split(' ').includes(name)
  const find = name => gitNodes.find(node => hasClass(node, name))

  const sidePanel = find('dsh-ide-kit-sidebar')
  assert.ok(sidePanel, 'source control renders in the side panel')
  assert.equal(sidePanel.props.className, 'dsh-ide-kit-sidebar', 'all three views share one side-panel width')
  assert.ok(!source.includes('dsh-ide-kit-sidebar-wide'), 'no per-view side-panel width may remain')
  const gitPanel = find('dsh-ide-kit-git')
  assert.ok(gitPanel, 'source control renders')
  const workspace = find('dsh-ide-kit-workspace')
  const docked = workspace.children.filter(child => child && child.props && typeof child.props.className === 'string' && hasClass(child, 'dsh-ide-kit-git'))
  assert.equal(docked.length, 0, 'nothing may be docked to the right of the editor')

  // The commit box belongs above the change list, not pinned to the bottom.
  const order = gitPanel.children.map(child => (child && child.props ? child.props.className : ''))
  assert.ok(order.includes('dsh-ide-kit-commit-box') && order.includes('dsh-ide-kit-git-list'))
  assert.ok(order.indexOf('dsh-ide-kit-commit-box') < order.indexOf('dsh-ide-kit-git-list'), 'the commit box must sit above the change list')

  // The three views share the header evenly, so their hit areas match.
  const head = gitPanel.children[0]
  assert.equal(head.children.length, 3, 'the view tabs are exactly three')
  assert.ok(
    source.includes('.dsh-ide-kit-git-head{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))'),
    'the tabs must split the header width equally',
  )
})

test('the side panel is a user-toggled column that stays open after a file is selected', async () => {
  const captured = loadModule({ fetch: statusFetch })
  const React = statefulReact()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React
    if (specifier === 'react-dom') return { createPortal: () => null }
    throw new Error('unexpected require: ' + specifier)
  })

  let tabBody
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: { register() { return function () {} } },
    slots: {
      inject(_name, callback) { return callback() },
      register(options, component) {
        if (options.name === 'sidebar.right.pane.tab') tabBody = component
        return function () {}
      },
    },
  })

  const props = { sessionId: 'session-1', useTabInfo: () => ({ tab: { actions: { close() {} } } }) }
  const render = () => {
    React.begin()
    const element = tabBody(props)
    return element.type(element.props)
  }
  const nodesOf = tree => {
    const nodes = []
    const walk = node => {
      if (node === null || node === undefined) return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (typeof node !== 'object') return
      if (node.props) nodes.push(node)
      if (node.children) node.children.forEach(walk)
    }
    walk(tree)
    return nodes
  }
  const hasClass = (node, name) => String(node.props.className || '').split(' ').includes(name)

  render()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))

  // The docked column starts with the editor alone; the activity bar opens the side panel.
  let nodes = nodesOf(render())
  assert.ok(!nodes.some(node => hasClass(node, 'dsh-ide-kit-sidebar')), 'the docked panel starts with the side panel collapsed')
  const activity = nodes.find(node => hasClass(node, 'dsh-ide-kit-activity'))
  assert.ok(activity, 'the activity bar renders')
  activity.children[0].props.onClick()
  nodes = nodesOf(render())
  assert.ok(nodes.some(node => hasClass(node, 'dsh-ide-kit-sidebar')), 'the activity bar opens the side panel')

  const explorer = nodes.find(node => Array.isArray(node.props.files) && typeof node.props.onOpen === 'function')
  assert.ok(explorer, 'the file explorer renders in the side panel')
  explorer.props.onOpen('README.md')
  nodes = nodesOf(render())
  assert.ok(nodes.some(node => hasClass(node, 'dsh-ide-kit-sidebar')), 'the side panel stays open after a file is selected')
  assert.ok(
    !source.includes('.dsh-ide-kit-panel-compact .dsh-ide-kit-sidebar{position:absolute'),
    'the docked side panel is a column beside the editor, not an overlay',
  )

  // The splitter sets the width: arrow keys nudge it, double-click restores the default.
  const resizer = nodes.find(node => hasClass(node, 'dsh-ide-kit-resizer'))
  assert.ok(resizer, 'the side panel has a width handle')
  assert.equal(resizer.props['aria-valuenow'], 220)
  resizer.props.onKeyDown({ key: 'ArrowRight', preventDefault() {} })
  nodes = nodesOf(render())
  assert.equal(nodes.find(node => hasClass(node, 'dsh-ide-kit-resizer')).props['aria-valuenow'], 236)
  nodes.find(node => hasClass(node, 'dsh-ide-kit-resizer')).props.onDoubleClick()
  nodes = nodesOf(render())
  assert.equal(nodes.find(node => hasClass(node, 'dsh-ide-kit-resizer')).props['aria-valuenow'], 220)
  assert.equal(nodes.find(node => hasClass(node, 'dsh-ide-kit-sidebar')).props.style.width, '220px')

  // The header toggle expands and collapses it on demand.
  const toggle = nodes.find(node => hasClass(node, 'dsh-ide-kit-brand'))
  assert.equal(toggle.props.title, '收起侧栏')
  assert.equal(toggle.props['aria-expanded'], 'true')
  toggle.props.onClick()
  nodes = nodesOf(render())
  assert.ok(!nodes.some(node => hasClass(node, 'dsh-ide-kit-sidebar')), 'the header toggle collapses the side panel')
  const collapsedToggle = nodes.find(node => hasClass(node, 'dsh-ide-kit-brand'))
  assert.equal(collapsedToggle.props.title, '展开侧栏')
  assert.equal(collapsedToggle.props['aria-expanded'], 'false')
  collapsedToggle.props.onClick()
  nodes = nodesOf(render())
  assert.ok(nodes.some(node => hasClass(node, 'dsh-ide-kit-sidebar')), 'the header toggle expands it again')

  // So does the active activity icon.
  const activityAgain = nodes.find(node => hasClass(node, 'dsh-ide-kit-activity'))
  activityAgain.children[0].props.onClick()
  nodes = nodesOf(render())
  assert.ok(!nodes.some(node => hasClass(node, 'dsh-ide-kit-sidebar')), 'the active activity icon collapses the side panel')
})

test('switching sessions drops the previous session tabs and open file', async () => {
  const sessionFetch = async route => {
    const url = String(route)
    if (url.includes('/file?')) {
      return {
        status: 200,
        json: async () => ({ ok: true, path: 'README.md', version: 'v1', text: '# old session\n' }),
      }
    }
    return statusFetch(route)
  }
  const captured = loadModule({ fetch: sessionFetch })
  const React = statefulReact()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React
    if (specifier === 'react-dom') return { createPortal: () => null }
    throw new Error('unexpected require: ' + specifier)
  })

  let tabBody
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: { register() { return function () {} } },
    slots: {
      inject(_name, callback) { return callback() },
      register(options, component) {
        if (options.name === 'sidebar.right.pane.tab') tabBody = component
        return function () {}
      },
    },
  })

  let currentSession = 'session-1'
  const render = () => {
    React.begin()
    const element = tabBody({
      sessionId: currentSession,
      useTabInfo: () => ({ tab: { actions: { close() {} } } }),
    })
    return element.type(element.props)
  }
  const nodesOf = tree => {
    const nodes = []
    const walk = node => {
      if (node === null || node === undefined) return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (typeof node !== 'object') return
      if (node.props) nodes.push(node)
      if (node.children) node.children.forEach(walk)
    }
    walk(tree)
    return nodes
  }
  const hasClass = (node, name) => String(node.props.className || '').split(' ').includes(name)

  render()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  let nodes = nodesOf(render())
  nodes.find(node => hasClass(node, 'dsh-ide-kit-activity')).children[0].props.onClick()
  nodes = nodesOf(render())
  const explorer = nodes.find(node => Array.isArray(node.props.files) && typeof node.props.onOpen === 'function')
  explorer.props.onOpen('README.md')
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  nodes = nodesOf(render())
  // EditorView is a function component; the recording tree holds its element.
  const editor = nodes.find(node => node.props && node.props.tab && typeof node.props.onSave === 'function')
  assert.ok(editor, 'the file opens in the editor')
  assert.equal(editor.props.tab.path, 'README.md')
  assert.equal(editor.props.tab.text, '# old session\n')

  // A new session is a new workspace: the old tab must not carry over.
  currentSession = 'session-2'
  render()
  nodes = nodesOf(render())
  assert.ok(
    !nodes.some(node => node.props && node.props.tab && node.props.tab.path === 'README.md'),
    'the previous session editor must be gone',
  )
  assert.ok(!nodes.some(node => hasClass(node, 'dsh-ide-kit-tab')), 'no file tab may remain from the previous session')
})

test('the merge action uses the branch shown in the picker even when it was not re-selected', async () => {
  const calls = []
  const fetchMock = async (route, init) => {
    const url = String(route)
    if (init && init.method === 'POST') {
      calls.push({ url, body: JSON.parse(init.body) })
      return { status: 200, json: async () => ({ ok: true, data: { state: 'merged', head: 'abcdef1234' }, summary: 'merged' }) }
    }
    return statusFetch(route)
  }
  const captured = loadModule({ fetch: fetchMock })
  const React = statefulReact()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React
    if (specifier === 'react-dom') return { createPortal: () => null }
    throw new Error('unexpected require: ' + specifier)
  })

  let mainComponent
  module.apply({
    get: () => undefined,
    slots: {
      inject(_name, callback) { return callback() },
      register(options, component) {
        if (options.name === 'main') mainComponent = component
        return function () {}
      },
    },
  })

  const render = () => {
    React.begin()
    const wrapper = mainComponent({ useSessions: () => 'session-1' })
    return wrapper.type(wrapper.props)
  }
  const nodesOf = tree => {
    const nodes = []
    const walk = node => {
      if (node === null || node === undefined) return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (typeof node !== 'object') return
      if (node.props) nodes.push(node)
      if (node.children) node.children.forEach(walk)
    }
    walk(tree)
    return nodes
  }
  const hasClass = (node, name) => String(node.props.className || '').split(' ').includes(name)

  render()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  let nodes = nodesOf(render())
  nodes.find(node => hasClass(node, 'dsh-ide-kit-activity')).children[2].props.onClick()
  nodes = nodesOf(render())
  const gitHead = nodes.find(node => hasClass(node, 'dsh-ide-kit-git-head'))
  gitHead.children[2].props.onClick()
  nodes = nodesOf(render())

  const picker = nodes.find(node => node.props && node.props.ariaLabel === '选择要合并的分支')
  assert.ok(picker, 'the merge tab renders the branch picker')
  assert.equal(picker.props.value, 'feature/x', 'the picker shows the first candidate before any click')

  const startButton = nodes.find(node => node.type === 'button'
    && Array.isArray(node.children) && node.children.includes('开始合并'))
  assert.ok(startButton, 'the merge tab has a start button')
  startButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))

  const mergeCall = calls.find(call => call.url.includes('api/dsh-ide/merge'))
  assert.ok(mergeCall, 'the merge request is sent')
  assert.equal(mergeCall.body.action, 'start')
  assert.equal(mergeCall.body.branch, 'feature/x')
  assert.equal(mergeCall.body.sessionId, 'session-1')
})

test('non-git workspace still loads files in the explorer', async () => {
  const nonGitFetch = async route => {
    const url = String(route)
    if (url.includes('/status')) {
      return { status: 200, json: async () => ({ ok: false, error: '[ide: IDE_NOT_A_REPOSITORY] not a git repo', code: 'IDE_NOT_A_REPOSITORY' }) }
    }
    if (url.includes('/files')) {
      return { status: 200, json: async () => ({ ok: true, data: { files: ['notes.md', 'src/app.js'] } }) }
    }
    return { status: 200, json: async () => ({ ok: false, error: 'unavailable' }) }
  }
  const captured = loadModule({ fetch: nonGitFetch })
  const React = statefulReact()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React
    if (specifier === 'react-dom') return { createPortal: () => null }
    throw new Error('unexpected require: ' + specifier)
  })
  let mainComponent
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: { register() { return function () {} } },
    slots: {
      inject(_name, callback) { return callback() },
      register(options, component) {
        if (options.name === 'main') mainComponent = component
        return function () {}
      },
    },
  })
  const render = () => {
    React.begin()
    const wrapper = mainComponent({ useSessions: () => 'session-1' })
    return wrapper.type(wrapper.props)
  }
  const nodesOf = tree => {
    const nodes = []
    const walk = node => {
      if (node === null || node === undefined) return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (typeof node !== 'object') return
      if (node.props) nodes.push(node)
      if (node.children) node.children.forEach(walk)
    }
    walk(tree)
    return nodes
  }
  render()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  const nodes = nodesOf(render())
  const explorer = nodes.find(node => Array.isArray(node.props.files) && typeof node.props.onOpen === 'function')
  assert.ok(explorer, 'explorer still renders in a non-git workspace')
  assert.deepEqual(explorer.props.files, ['notes.md', 'src/app.js'])
})

test('refresh syncs clean open tabs and marks dirty tabs as externally changed', async () => {
  let diskVersion = 'v1'
  let diskText = 'initial\n'
  const syncFetch = async route => {
    const url = String(route)
    if (url.includes('/file?')) {
      return { status: 200, json: async () => ({ ok: true, path: 'a.txt', version: diskVersion, text: diskText }) }
    }
    return statusFetch(route)
  }
  const captured = loadModule({ fetch: syncFetch })
  const React = statefulReact()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React
    if (specifier === 'react-dom') return { createPortal: () => null }
    throw new Error('unexpected require: ' + specifier)
  })
  let mainComponent
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: { register() { return function () {} } },
    slots: {
      inject(_name, callback) { return callback() },
      register(options, component) {
        if (options.name === 'main') mainComponent = component
        return function () {}
      },
    },
  })
  const render = () => {
    React.begin()
    const wrapper = mainComponent({ useSessions: () => 'session-1' })
    return wrapper.type(wrapper.props)
  }
  const nodesOf = tree => {
    const nodes = []
    const walk = node => {
      if (node === null || node === undefined) return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (typeof node !== 'object') return
      if (node.props) nodes.push(node)
      if (node.children) node.children.forEach(walk)
    }
    walk(tree)
    return nodes
  }
  render()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  let nodes = nodesOf(render())
  const explorer = nodes.find(node => Array.isArray(node.props.files) && typeof node.props.onOpen === 'function')
  explorer.props.onOpen('a.txt')
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))

  // Simulate agent editing a.txt on disk while the tab is clean.
  diskVersion = 'v2'
  diskText = 'updated by agent\n'
  nodes = nodesOf(render())
  const refreshBtn = nodes.find(node => node.props && node.props['aria-label'] === '刷新')
  assert.ok(refreshBtn)
  refreshBtn.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  nodes = nodesOf(render())
  let editor = nodes.find(node => node.props && node.props.tab && typeof node.props.onSave === 'function')
  assert.equal(editor.props.tab.text, 'updated by agent\n')
  assert.equal(editor.props.tab.version, 'v2')
  assert.equal(editor.props.tab.staleExternal, false)

  // Now user edits locally, then agent edits again on disk: dirty tab keeps user text and flags staleExternal.
  editor.props.onChange('a.txt', 'user local edit\n')
  diskVersion = 'v3'
  diskText = 'agent second edit\n'
  nodes = nodesOf(render())
  nodes.find(node => node.props && node.props['aria-label'] === '刷新').props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  nodes = nodesOf(render())
  editor = nodes.find(node => node.props && node.props.tab && typeof node.props.onSave === 'function')
  assert.equal(editor.props.tab.text, 'user local edit\n')
  assert.equal(editor.props.tab.staleExternal, true)
})

test('staging more than 50 files batches requests in groups of 50', async () => {
  const unstaged = Array.from({ length: 65 }, (_, index) => `file-${index}.txt`)
  const stageBatches = []
  const batchFetch = async (route, init) => {
    const url = String(route)
    if (url.includes('/stage') && init && init.method === 'POST') {
      stageBatches.push(JSON.parse(init.body).paths.length)
      return { status: 200, json: async () => ({ ok: true, data: {}, summary: 'staged' }) }
    }
    if (url.includes('/status')) {
      return {
        status: 200,
        json: async () => ({
          ok: true,
          data: {
            repository: '/repo', branch: { head: 'main' }, writeAllowed: true,
            staged: [], unstaged, untracked: [], conflicts: [],
          },
        }),
      }
    }
    return statusFetch(route)
  }
  const captured = loadModule({ fetch: batchFetch })
  const React = statefulReact()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React
    if (specifier === 'react-dom') return { createPortal: () => null }
    throw new Error('unexpected require: ' + specifier)
  })
  let mainComponent
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: { register() { return function () {} } },
    slots: {
      inject(_name, callback) { return callback() },
      register(options, component) {
        if (options.name === 'main') mainComponent = component
        return function () {}
      },
    },
  })
  const render = () => {
    React.begin()
    const wrapper = mainComponent({ useSessions: () => 'session-1' })
    return wrapper.type(wrapper.props)
  }
  const nodesOf = tree => {
    const nodes = []
    const walk = node => {
      if (node === null || node === undefined) return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (typeof node !== 'object') return
      if (node.props) nodes.push(node)
      if (node.children) node.children.forEach(walk)
    }
    walk(tree)
    return nodes
  }
  render()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  let nodes = nodesOf(render())
  nodes.find(node => node.props && node.props.className === 'dsh-ide-kit-activity').children[2].props.onClick()
  nodes = nodesOf(render())
  const stageAll = nodes.find(node => node.type === 'button' && Array.isArray(node.children) && node.children.includes('全部暂存'))
  assert.ok(stageAll)
  stageAll.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(stageBatches, [50, 15])
})

test('recovers automatically when session is not yet active after a restart', async () => {
  let active = false
  let scheduled = null
  const restartFetch = async route => {
    if (!active) {
      return {
        status: 200,
        json: async () => ({
          ok: false,
          error: '[ide: IDE_CONTEXT_UNAVAILABLE] that session is not active; open it and try again',
          code: 'IDE_CONTEXT_UNAVAILABLE',
        }),
      }
    }
    return statusFetch(route)
  }
  const captured = loadModule({
    fetch: restartFetch,
    setTimeout(fn) {
      scheduled = fn
      return 1
    },
    clearTimeout() {
      scheduled = null
    },
  })
  const React = statefulReact()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React
    if (specifier === 'react-dom') return { createPortal: () => null }
    throw new Error('unexpected require: ' + specifier)
  })
  let tabBody
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: { register() { return function () {} } },
    slots: {
      inject(_name, callback) { return callback() },
      register(options, component) {
        if (options.name === 'sidebar.right.pane.tab') tabBody = component
        return function () {}
      },
    },
  })
  const render = () => {
    React.begin()
    const el = tabBody({ sessionId: 'session-1', useTabInfo: () => ({ tab: { actions: { close() {} } } }) })
    return el.type(el.props)
  }
  const textsOf = tree => {
    const out = []
    const walk = node => {
      if (node === null || node === undefined) return
      if (typeof node === 'string') { out.push(node); return }
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (node.children) node.children.forEach(walk)
    }
    walk(tree)
    return out
  }

  render()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(typeof scheduled, 'function', 'schedules an automatic retry')
  const waitingTexts = textsOf(render())
  assert.ok(waitingTexts.some(text => text.includes('正在等待会话激活')), 'shows calm waiting banner instead of fatal error')
  assert.ok(!waitingTexts.some(text => text.includes('IDE_CONTEXT_UNAVAILABLE')), 'hides transient error during auto-retry')
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(typeof scheduled, 'function', 'keeps retry scheduled while still inactive')

  // Session finishes activating on the host: the scheduled retry recovers the panel.
  active = true
  scheduled()
  render()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  const recoveredTexts = textsOf(render())
  assert.ok(!recoveredTexts.some(text => text.includes('正在等待会话激活')), 'clears waiting banner after recovery')
  assert.ok(recoveredTexts.some(text => text.includes('dsh-ide')), 'loads repository header after recovery')
})

test('stage updates status in place without re-fetching files or log, and shows notice in statusbar', async () => {
  const getCounts = { status: 0, files: 0, log: 0, branches: 0 }
  let stagedList = []
  let unstagedList = ['a.js']
  const stageFetch = async (route, init) => {
    const url = String(route)
    if (url.includes('/stage') && init && init.method === 'POST') {
      stagedList = ['a.js']
      unstagedList = []
      return { status: 200, json: async () => ({ ok: true, data: {}, summary: 'staged' }) }
    }
    if (url.includes('/status')) {
      getCounts.status += 1
      return {
        status: 200,
        json: async () => ({
          ok: true,
          data: {
            repository: '/repo', branch: { head: 'main' }, writeAllowed: true,
            staged: stagedList, unstaged: unstagedList, untracked: [], conflicts: [],
          },
        }),
      }
    }
    if (url.includes('/files')) { getCounts.files += 1; return { status: 200, json: async () => ({ ok: true, data: { files: ['a.js'] } }) } }
    if (url.includes('/log')) { getCounts.log += 1; return { status: 200, json: async () => ({ ok: true, data: { commits: [] } }) } }
    if (url.includes('/branches')) { getCounts.branches += 1; return { status: 200, json: async () => ({ ok: true, data: { branches: [{ name: 'main' }] } }) } }
    return statusFetch(route)
  }
  const captured = loadModule({ fetch: stageFetch, setTimeout: () => 1, clearTimeout: () => {} })
  const React = statefulReact()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React
    if (specifier === 'react-dom') return { createPortal: () => null }
    throw new Error('unexpected require: ' + specifier)
  })
  let mainComponent
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: { register() { return function () {} } },
    slots: {
      inject(_name, callback) { return callback() },
      register(options, component) {
        if (options.name === 'main') mainComponent = component
        return function () {}
      },
    },
  })
  const render = () => {
    React.begin()
    const wrapper = mainComponent({ useSessions: () => 'session-1' })
    return wrapper.type(wrapper.props)
  }
  const nodesOf = tree => {
    const nodes = []
    const walk = node => {
      if (node === null || node === undefined) return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (typeof node !== 'object') return
      if (node.props) nodes.push(node)
      if (node.children) node.children.forEach(walk)
    }
    walk(tree)
    return nodes
  }
  render()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  let nodes = nodesOf(render())
  nodes.find(node => node.props && node.props.className === 'dsh-ide-kit-activity').children[2].props.onClick()
  nodes = nodesOf(render())
  const beforeFiles = getCounts.files
  const beforeLog = getCounts.log
  const stageBtn = nodes.find(node => node.props && node.props['aria-label'] === '暂存 a.js')
  assert.ok(stageBtn)
  stageBtn.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(getCounts.files, beforeFiles, 'staging must not re-fetch workspace files')
  assert.equal(getCounts.log, beforeLog, 'staging must not re-fetch commit log')

  nodes = nodesOf(render())
  const statusNotice = nodes.find(node => node.props && String(node.props.className || '').includes('dsh-ide-kit-status-notice'))
  assert.ok(statusNotice, 'transient notice renders inside the fixed-height statusbar')
  assert.ok(!nodes.some(node => node.props && node.props.className === 'dsh-ide-kit-notice'), 'no top notice banner shifts the workspace layout')
})

test('formatLineRef and tokenizeCode produce expected line refs and syntax tokens', () => {
  const start = source.indexOf('const HIGHLIGHT_MAX_CHARS =')
  const end = source.indexOf('    // ── editor', start)
  assert.ok(start > 0 && end > start)
  const sandbox = {
    h(type, props, ...children) { return { type, props, children } },
    basename(p) { const i = String(p).lastIndexOf('/'); return i === -1 ? String(p) : String(p).slice(i + 1) },
  }
  vm.runInNewContext(source.slice(start, end) + '\nthis.formatLineRef = formatLineRef;\nthis.tokenizeCode = tokenizeCode;', sandbox)

  const sample = 'const x = 1\nconst y = 2\nconst z = 3\n'
  assert.equal(sandbox.formatLineRef('src/a.js', sample, 0, 0), 'src/a.js')
  assert.equal(sandbox.formatLineRef('src/a.js', sample, 6, 6), 'src/a.js:1')
  assert.equal(sandbox.formatLineRef('src/a.js', sample, 0, 12), 'src/a.js:1')
  assert.equal(sandbox.formatLineRef('src/a.js', sample, 0, 23), 'src/a.js:1-2')

  const tokens = sandbox.tokenizeCode('src/a.js', 'const n = 42 // hi\n')
  assert.ok(Array.isArray(tokens))
  assert.ok(tokens.some(node => node && node.props && node.props.className === 'dsh-ide-kit-tok-kw' && node.children[0] === 'const'))
  assert.ok(tokens.some(node => node && node.props && node.props.className === 'dsh-ide-kit-tok-num' && node.children[0] === '42'))
  assert.ok(tokens.some(node => node && node.props && node.props.className === 'dsh-ide-kit-tok-cmt' && node.children[0] === '// hi'))
  assert.equal(sandbox.tokenizeCode('notes.txt', 'plain text'), null)
  assert.equal(sandbox.tokenizeCode('big.js', 'a'.repeat(200001)), null)

  // Enhanced SQL highlighting: keywords, types, built-in functions, backticks, MyBatis/named params and # comments.
  const sqlTokens = sandbox.tokenizeCode(
    'schema.sql',
    'CREATE TABLE `users` (id BIGINT, name VARCHAR(64));\nSELECT COUNT(id), COALESCE(name, \'x\') FROM `users` WHERE id = #{userId} AND code = :code # mysql comment\n',
  )
  assert.ok(sqlTokens.some(n => n && n.props && n.props.className === 'dsh-ide-kit-tok-kw' && n.children[0] === 'SELECT'))
  assert.ok(sqlTokens.some(n => n && n.props && n.props.className === 'dsh-ide-kit-tok-type' && n.children[0] === 'BIGINT'))
  assert.ok(sqlTokens.some(n => n && n.props && n.props.className === 'dsh-ide-kit-tok-type' && n.children[0] === 'COUNT'))
  assert.ok(sqlTokens.some(n => n && n.props && n.props.className === 'dsh-ide-kit-tok-attr' && n.children[0] === '#{userId}'))
  assert.ok(sqlTokens.some(n => n && n.props && n.props.className === 'dsh-ide-kit-tok-attr' && n.children[0] === ':code'))
  assert.ok(sqlTokens.some(n => n && n.props && n.props.className === 'dsh-ide-kit-tok-cmt' && n.children[0] === '# mysql comment'))

  // Backend config/infra files (Dockerfile, .env, .toml, .rb, .php, Java annotations) are highlighted.
  const dockerTokens = sandbox.tokenizeCode('deploy/Dockerfile', 'FROM node:22\n# comment\nRUN npm ci\n')
  assert.ok(dockerTokens && dockerTokens.some(node => node && node.props && node.props.className === 'dsh-ide-kit-tok-kw' && node.children[0] === 'FROM'))
  const envTokens = sandbox.tokenizeCode('.env.local', 'PORT=3000\n# secret\n')
  assert.ok(envTokens && envTokens.some(node => node && node.props && node.props.className === 'dsh-ide-kit-tok-attr' && node.children[0] === 'PORT'))
  const rbTokens = sandbox.tokenizeCode('app.rb', 'def greet\n  true\nend\n')
  assert.ok(rbTokens && rbTokens.some(node => node && node.props && node.props.className === 'dsh-ide-kit-tok-kw' && node.children[0] === 'def'))
  const javaTokens = sandbox.tokenizeCode('UserService.java', '@Service\npublic class UserService {}\n')
  assert.ok(javaTokens && javaTokens.some(node => node && node.props && node.props.className === 'dsh-ide-kit-tok-attr' && node.children[0] === '@Service'))
})

test('renderMarkdown safely renders headings, tables, code blocks and strips unsafe links', () => {
  const baseStart = source.indexOf('function basename(path) {')
  const baseEnd = source.indexOf('function shortRepoLabel(path) {', baseStart)
  const start = source.indexOf('const HIGHLIGHT_MAX_CHARS =')
  const end = source.indexOf('    // ── editor', start)
  assert.ok(baseStart > 0 && start > 0 && end > start)
  const sandbox = {
    h(type, props, ...children) { return { type, props, children } },
  }
  vm.runInNewContext(
    source.slice(baseStart, baseEnd) + '\n' + source.slice(start, end) + '\nthis.renderMarkdown = renderMarkdown;',
    sandbox,
  )

  const md = [
    '# Title',
    '',
    'Hello **world** and [ok](https://example.com) and [xss](javascript:alert(1)).',
    '',
    '| Key | Val |',
    '| --- | --- |',
    '| a | `1` |',
    '',
    '```js',
    'const x = 1',
    '```',
  ].join('\n')
  const tree = sandbox.renderMarkdown(md)
  const nodes = []
  const walk = node => {
    if (!node) return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (typeof node !== 'object') return
    nodes.push(node)
    if (node.children) node.children.forEach(walk)
  }
  walk(tree)
  assert.ok(nodes.some(n => n.type === 'h1'), 'renders heading')
  assert.ok(nodes.some(n => n.type === 'table'), 'renders GFM table')
  assert.ok(nodes.some(n => n.type === 'pre'), 'renders fenced code block')
  const links = nodes.filter(n => n.type === 'a')
  assert.equal(links.length, 1, 'unsafe javascript: link must not render as an anchor')
  assert.equal(links[0].props.href, 'https://example.com')
})

test('go-to-definition resolves relative imports, aliases, namespace methods and definition lines', () => {
  const start = source.indexOf('const HIGHLIGHT_MAX_CHARS =')
  const end = source.indexOf('    // ── editor', start)
  assert.ok(start > 0 && end > start)
  const sandbox = {
    h(type, props, ...children) { return { type, props, children } },
    basename(p) {
      const normalized = String(p || '').replace(/\\/g, '/')
      const slash = normalized.lastIndexOf('/')
      return slash === -1 ? normalized : normalized.slice(slash + 1)
    },
  }
  vm.runInNewContext(
    source.slice(start, end)
      + '\nthis.resolveImportPath = resolveImportPath;'
      + '\nthis.resolveGoPackageFiles = resolveGoPackageFiles;'
      + '\nthis.inferVarType = inferVarType;'
      + '\nthis.resolveTypeFile = resolveTypeFile;'
      + '\nthis.extractJavaParents = extractJavaParents;'
      + '\nthis.findMyBatisCounterpart = findMyBatisCounterpart;'
      + '\nthis.inferModuleRoot = inferModuleRoot;'
      + '\nthis.rankDefMatches = rankDefMatches;'
      + '\nthis.parseImports = parseImports;'
      + '\nthis.symbolAtOffset = symbolAtOffset;'
      + '\nthis.findDefinitionLine = findDefinitionLine;',
    sandbox,
  )

  const workspaceFiles = ['src/index.js', 'src/utils/helper.ts', 'src/components/index.tsx', 'src/api.py']
  assert.equal(sandbox.resolveImportPath('src/index.js', './utils/helper', workspaceFiles), 'src/utils/helper.ts')
  assert.equal(sandbox.resolveImportPath('src/index.js', './utils/helper.js', workspaceFiles), 'src/utils/helper.ts')
  assert.equal(sandbox.resolveImportPath('src/index.js', './components', workspaceFiles), 'src/components/index.tsx')
  assert.equal(sandbox.resolveImportPath('src/utils/helper.ts', '@/index', workspaceFiles), 'src/index.js')

  const code = [
    "import DefaultFn, { foo, bar as baz } from './utils/helper.js'",
    "import * as ns from './components'",
    "const { run } = require('./utils/helper')",
    'baz()',
    'ns.renderCard()',
  ].join('\n')
  const imports = sandbox.parseImports(code)
  assert.equal(imports.DefaultFn.specifier, './utils/helper.js')
  assert.equal(imports.foo.original, 'foo')
  assert.equal(imports.baz.original, 'bar')
  assert.equal(imports.ns.namespace, true)
  assert.equal(imports.run.original, 'run')

  const pathOffset = code.indexOf('./utils/helper.js') + 4
  assert.deepEqual({ ...sandbox.symbolAtOffset(code, pathOffset) }, { kind: 'specifier', specifier: './utils/helper.js' })
  const bazOffset = code.lastIndexOf('baz') + 1
  assert.deepEqual({ ...sandbox.symbolAtOffset(code, bazOffset) }, { kind: 'symbol', name: 'baz', qualifier: null, line: 4 })
  const methodOffset = code.indexOf('renderCard') + 2
  assert.deepEqual({ ...sandbox.symbolAtOffset(code, methodOffset) }, { kind: 'symbol', name: 'renderCard', qualifier: 'ns', line: 5 })

  const targetSource = 'const a = 1\nexport async function bar(x) {\n  return x\n}\n'
  assert.equal(sandbox.findDefinitionLine(targetSource, 'bar', null), 2)
  assert.equal(sandbox.findDefinitionLine(targetSource, 'bar', 2), null)

  // Backend imports & method definitions: Java, Go, Rust, Python, SQL, MyBatis XML.
  const backendFiles = [
    'src/main/java/com/example/service/UserService.java',
    'internal/user/service.go',
    'app/services/order.py',
  ]
  const javaImports = sandbox.parseImports('import com.example.service.UserService;\n')
  assert.equal(
    sandbox.resolveImportPath('src/main/java/com/example/App.java', javaImports.UserService.specifier, backendFiles),
    'src/main/java/com/example/service/UserService.java',
  )
  const goImports = sandbox.parseImports('import (\n  u "myproj/internal/user"\n)\n')
  assert.equal(
    sandbox.resolveImportPath('cmd/main.go', goImports.u.specifier, backendFiles),
    'internal/user/service.go',
  )
  const pyImports = sandbox.parseImports('from app.services.order import create_order as mk\n')
  assert.equal(
    sandbox.resolveImportPath('app/main.py', pyImports.mk.specifier, backendFiles),
    'app/services/order.py',
  )

  assert.equal(sandbox.findDefinitionLine('public class UserService {\n  public User getUserById(Long id) {\n    return null;\n  }\n}\n', 'getUserById', null), 2)
  assert.equal(sandbox.findDefinitionLine('public interface UserMapper {\n  Map<String, Object> queryByName(String name);\n}\n', 'queryByName', null), 2)
  assert.equal(sandbox.findDefinitionLine('public class Util {\n  public static final List<String> parseIds(String raw) { return null; }\n}\n', 'parseIds', null), 2)
  assert.equal(sandbox.findDefinitionLine('package user\nfunc (s *Service) GetUser(id int) error {\n  return nil\n}\n', 'GetUser', null), 2)
  assert.equal(sandbox.findDefinitionLine('pub async fn handle_req() {}\n', 'handle_req', null), 1)
  assert.equal(sandbox.findDefinitionLine('-- schema\nCREATE TABLE IF NOT EXISTS `users` (id BIGINT);\n', 'users', null), 2)
  assert.equal(sandbox.findDefinitionLine('<mapper>\n  <select id="findUserById">SELECT * FROM users</select>\n</mapper>\n', 'findUserById', null), 2)

  // Variable type inference, Java same-package / wildcard imports, and Go multi-file packages.
  const javaCtrl = 'import com.example.service.*;\npublic class UserController {\n  @Autowired\n  private UserService userService;\n  void run() { userService.getUserById(1L); }\n}\n'
  assert.equal(sandbox.inferVarType(javaCtrl, 'userService'), 'UserService')
  assert.equal(
    sandbox.resolveTypeFile('src/main/java/com/example/web/UserController.java', 'UserService', javaCtrl, backendFiles, {}),
    'src/main/java/com/example/service/UserService.java',
  )
  const samePkgFiles = ['src/main/java/com/example/service/OrderService.java', 'src/main/java/com/example/service/UserService.java']
  assert.equal(
    sandbox.resolveTypeFile('src/main/java/com/example/service/OrderService.java', 'UserService', 'package com.example.service;\n', samePkgFiles, {}),
    'src/main/java/com/example/service/UserService.java',
  )
  const multiGoFiles = ['internal/user/auth.go', 'internal/user/service.go', 'internal/user/service_test.go', 'internal/user/sub/extra.go']
  assert.deepEqual(
    [...sandbox.resolveGoPackageFiles('go:myproj/internal/user', multiGoFiles)],
    ['internal/user/auth.go', 'internal/user/service.go'],
  )

  // Java inheritance extraction, MyBatis Mapper <-> XML counterpart, module root & match ranking.
  assert.deepEqual(
    [...sandbox.extractJavaParents('public class UserServiceImpl extends BaseService<User> implements UserService, Auditable {\n}')],
    ['BaseService', 'UserService', 'Auditable'],
  )
  const mbFiles = [
    'order-service/src/main/java/com/example/mapper/UserMapper.java',
    'order-service/src/main/resources/mapper/UserMapper.xml',
  ]
  assert.equal(
    sandbox.findMyBatisCounterpart(mbFiles[0], 'public interface UserMapper {}', mbFiles),
    mbFiles[1],
  )
  assert.equal(
    sandbox.findMyBatisCounterpart(mbFiles[1], '<mapper namespace="com.example.mapper.UserMapper"></mapper>', mbFiles),
    mbFiles[0],
  )
  assert.equal(sandbox.inferModuleRoot('order-service/src/main/java/com/example/OrderApp.java'), 'order-service')
  const ranked = sandbox.rankDefMatches([
    { path: 'other-service/src/test/java/UserServiceTest.java', line: 10, text: 'void save()' },
    { path: 'order-service/src/main/java/com/example/UserServiceImpl.java', line: 22, text: 'public void save()' },
    { path: 'other-service/src/main/java/com/example/OrderService.java', line: 8, text: 'public void save()' },
  ], 'order-service/src/main/java/com/example/UserController.java', 'userService')
  assert.equal(ranked[0].path, 'order-service/src/main/java/com/example/UserServiceImpl.java')
  assert.equal(ranked[ranked.length - 1].path, 'other-service/src/test/java/UserServiceTest.java')

  // Verify the workspace fallback regexes stay accepted by the regex guard.
  const defPattern = '(?:function|class|const|let|var|type|interface|enum|record|struct|trait|def|fn|func)\\s+getUserById\\b'
    + '|func\\s*\\([^)]*\\)\\s*getUserById\\b'
    + '|(?:public|private|protected|static|final|abstract|default|override|async|void|boolean|int|long|double|float|[A-Z][A-Za-z0-9_<>?,.[\\] ]{0,60})\\s+getUserById\\s*\\('
    + '|\\bgetUserById\\s*:\\s*(?:async\\s+)?function\\b'
    + '|(?:TABLE|VIEW|FUNCTION|PROCEDURE)\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?[`"\\[]?getUserById\\b'
    + '|\\bid=["\']getUserById["\']'
  assert.equal(hasNestedQuantifier(defPattern), false, 'workspace go-to-definition regex must pass regex guard')
  const goPat = '(?:func|type|var|const)\\s+GetUser\\b|func\\s*\\([^)]*\\)\\s*GetUser\\b'
  assert.equal(hasNestedQuantifier(goPat), false, 'go package go-to-definition regex must pass regex guard')
})

test('clearing the search input clears previous search results immediately', async () => {
  const searchFetch = async route => {
    const url = String(route)
    if (url.includes('/search?')) {
      return {
        status: 200,
        json: async () => ({ ok: true, data: { matches: [{ path: 'src/a.js', line: 3, text: 'needle' }] }, truncated: false }),
      }
    }
    return statusFetch(route)
  }
  const captured = loadModule({ fetch: searchFetch })
  const React = statefulReact()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React
    if (specifier === 'react-dom') return { createPortal: () => null }
    throw new Error('unexpected require: ' + specifier)
  })
  let mainComponent
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: { register() { return function () {} } },
    slots: {
      inject(_name, callback) { return callback() },
      register(options, component) {
        if (options.name === 'main') mainComponent = component
        return function () {}
      },
    },
  })
  const render = () => {
    React.begin()
    const wrapper = mainComponent({ useSessions: () => 'session-1' })
    return wrapper.type(wrapper.props)
  }
  const nodesOf = tree => {
    const nodes = []
    const walk = node => {
      if (node === null || node === undefined) return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (typeof node !== 'object') return
      if (node.props) nodes.push(node)
      if (node.children) node.children.forEach(walk)
    }
    walk(tree)
    return nodes
  }
  render()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  let nodes = nodesOf(render())
  nodes.find(node => node.props && node.props.className === 'dsh-ide-kit-activity').children[1].props.onClick()
  nodes = nodesOf(render())
  const searchInput = nodes.find(node => node.type === 'input' && node.props && node.props['aria-label'] === '搜索')
  assert.ok(searchInput)
  searchInput.props.onChange({ target: { value: 'needle' } })
  nodes = nodesOf(render())
  const searchBtn = nodes.find(node => node.type === 'button' && Array.isArray(node.children) && node.children.includes('搜索'))
  searchBtn.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  nodes = nodesOf(render())
  assert.ok(nodes.some(node => node.props && String(node.props.className || '').includes('dsh-ide-kit-result-match')), 'shows matches after search')

  // Clearing the search input immediately clears the previous matches.
  nodes.find(node => node.type === 'input' && node.props && node.props['aria-label'] === '搜索').props.onChange({ target: { value: '' } })
  nodes = nodesOf(render())
  assert.ok(!nodes.some(node => node.props && String(node.props.className || '').includes('dsh-ide-kit-result-match')), 'clears previous matches when input is emptied')
})

test('read-only capabilities disable file creation and mark editor read-only', async () => {
  const roFetch = async route => {
    const url = String(route)
    if (url.includes('/status')) {
      return {
        status: 200,
        json: async () => ({
          ok: true,
          data: {
            repository: '/repo', branch: { head: 'main' }, writeAllowed: false,
            staged: [], unstaged: [], untracked: [], conflicts: [],
            capabilities: { fileWrite: false, gitWrite: false, policyMode: 'read-only' },
          },
        }),
      }
    }
    if (url.includes('/files')) {
      return {
        status: 200,
        json: async () => ({
          ok: true,
          data: { files: ['a.js'], capabilities: { fileWrite: false, gitWrite: false, policyMode: 'read-only' } },
        }),
      }
    }
    if (url.includes('/file?')) {
      return { status: 200, json: async () => ({ ok: true, path: 'a.js', version: 'v1', text: 'const x = 1\n' }) }
    }
    return statusFetch(route)
  }
  const captured = loadModule({ fetch: roFetch })
  const React = statefulReact()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React
    if (specifier === 'react-dom') return { createPortal: () => null }
    throw new Error('unexpected require: ' + specifier)
  })
  let mainComponent
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: { register() { return function () {} } },
    slots: {
      inject(_name, callback) { return callback() },
      register(options, component) {
        if (options.name === 'main') mainComponent = component
        return function () {}
      },
    },
  })
  const render = () => {
    React.begin()
    const wrapper = mainComponent({ useSessions: () => 'session-1' })
    return wrapper.type(wrapper.props)
  }
  const nodesOf = tree => {
    const nodes = []
    const walk = node => {
      if (node === null || node === undefined) return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (typeof node !== 'object') return
      if (node.props) nodes.push(node)
      if (node.children) node.children.forEach(walk)
    }
    walk(tree)
    return nodes
  }
  render()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  let nodes = nodesOf(render())
  const explorer = nodes.find(node => Array.isArray(node.props.files) && typeof node.props.onOpen === 'function')
  assert.equal(explorer.props.onCreate, undefined, 'explorer hides create when fileWrite is false')
  explorer.props.onOpen('a.js')
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  nodes = nodesOf(render())
  const editor = nodes.find(node => node.props && node.props.tab && typeof node.props.onSave === 'function')
  assert.equal(editor.props.canWriteFiles, false, 'editor receives canWriteFiles=false in read-only mode')
})

test('explorer lazily loads directories via /dir and dims git-ignored entries', async () => {
  const dirCalls = []
  const lazyFetch = async route => {
    const url = String(route)
    if (url.includes('/dir')) {
      const parsed = new URL('http://x' + url)
      const p = parsed.searchParams.get('path') || ''
      dirCalls.push(p)
      if (p === '') {
        return {
          status: 200,
          json: async () => ({
            ok: true,
            data: {
              path: '',
              entries: [
                { name: 'node_modules', path: 'node_modules', type: 'directory', ignored: true },
                { name: 'src', path: 'src', type: 'directory', ignored: false },
                { name: '.env', path: '.env', type: 'file', ignored: true },
              ],
            },
          }),
        }
      }
      if (p === 'src') {
        return {
          status: 200,
          json: async () => ({
            ok: true,
            data: {
              path: 'src',
              entries: [{ name: 'App.tsx', path: 'src/App.tsx', type: 'file', ignored: false }],
            },
          }),
        }
      }
    }
    if (url.includes('/status')) {
      return { status: 200, json: async () => ({ ok: true, data: { repository: '/repo', branch: { head: 'main' }, writeAllowed: true, staged: [], unstaged: [], untracked: [], conflicts: [] } }) }
    }
    if (url.includes('/files')) return { status: 200, json: async () => ({ ok: true, data: { files: ['src/App.tsx'] } }) }
    if (url.includes('/branches')) return { status: 200, json: async () => ({ ok: true, data: { branches: [{ name: 'main' }] } }) }
    if (url.includes('/log')) return { status: 200, json: async () => ({ ok: true, data: { commits: [] } }) }
    return { status: 200, json: async () => ({ ok: true, data: {} }) }
  }
  const captured = loadModule({ fetch: lazyFetch })
  const React = statefulReact()
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React
    if (specifier === 'react-dom') return { createPortal: () => null }
    throw new Error('unexpected require: ' + specifier)
  })
  let mainComponent
  module.apply({
    effect(callback) { return callback() },
    sidebarRightTabs: { register() { return function () {} } },
    slots: {
      inject(_name, callback) { return callback() },
      register(options, component) {
        if (options.name === 'main') mainComponent = component
        return function () {}
      },
    },
  })
  const render = () => {
    React.begin()
    const wrapper = mainComponent({ useSessions: () => 'session-1' })
    return wrapper.type(wrapper.props)
  }
  const nodesOf = tree => {
    const nodes = []
    const walk = node => {
      if (node === null || node === undefined) return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (typeof node !== 'object') return
      if (node.props) nodes.push(node)
      if (node.children) node.children.forEach(walk)
    }
    walk(tree)
    return nodes
  }
  render()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.ok(dirCalls.includes(''), 'initial mount loads root directory')
  assert.ok(!dirCalls.includes('src'), 'subdirectories are not fetched until expanded')

  let nodes = nodesOf(render())
  const explorer = nodes.find(node => node.props && typeof node.props.onToggleDir === 'function')
  assert.ok(explorer, 'FileExplorer receives onToggleDir and dirEntries')
  assert.equal(explorer.props.dirEntries[''].length, 3)
  assert.equal(explorer.props.dirEntries[''][0].ignored, true)
  assert.equal(explorer.props.dirEntries[''][2].ignored, true)

  explorer.props.onToggleDir('src')
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.ok(dirCalls.includes('src'), 'expanding src lazily fetches /dir?path=src')
  nodes = nodesOf(render())
  const explorerAfter = nodes.find(node => node.props && typeof node.props.onToggleDir === 'function')
  assert.deepEqual(explorerAfter.props.dirEntries.src.map(e => e.path), ['src/App.tsx'])
})
