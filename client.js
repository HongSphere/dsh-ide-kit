/**
 * dsh-ide-kit — browser half.
 *
 * One entry card on the right Sidebar's guide ("开始") page and the tab it
 * opens. The tab is a small IDE: file explorer, content/file-name search, an
 * editor with version-guarded save, a diff viewer using the host's own
 * DiffBlock, and a source-control view (changes, history, branches, commit,
 * merge); all three activities share one side panel, which stays open when a
 * file or diff is selected. In the narrow docked column that panel is slimmer
 * and sits beside the editor, and a "主区打开" action opens the same panel in
 * the main area at full width. The right Sidebar's tab registry is an
 * `inject` dependency, so the plugin activates only once that Sidebar is up
 * and the entry never moves between cold starts; only a registry that refuses
 * the type falls back to the left panel list and a session header button.
 * Every operation goes through this plugin's own authenticated
 * `/api/dsh-ide/*` Host routes. Every slot id, tab kind, main-panel key and
 * CSS class is namespaced (`dsh-ide-kit-*`), and no other plugin's DOM or
 * styles are read or modified.
 */
window.__ModuleLoader__.load({
  id: 'dsh-ide-kit',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const useRef = React.useRef
    const useEffect = React.useEffect
    const useState = React.useState
    const useMemo = React.useMemo

    const hostPrimitives = (function () {
      try {
        return require('@deepseek-ai/dsh-client-ui-primitives')
      } catch {
        return null
      }
    })()
    const DiffBlock = hostPrimitives && typeof hostPrimitives.DiffBlock === 'function'
      ? hostPrimitives.DiffBlock : null
    const createPortal = (function () {
      try {
        const reactDom = require('react-dom')
        return reactDom && typeof reactDom.createPortal === 'function' ? reactDom.createPortal : null
      } catch {
        return null
      }
    })()

    function currentSessionIdOf(list) {
      if (!list) return null
      if (list.current) return list.current
      if (list.byId && typeof list.byId === 'object') {
        for (const row of Object.values(list.byId)) {
          if (row && row.retainedBy && Number(row.retainedBy.mainView || 0) > 0 && row.id) return row.id
        }
      }
      return null
    }

    function errorText(error) {
      return error && error.message ? error.message : String(error)
    }

    function basename(path) {
      const text = String(path || '')
      const slash = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
      return slash === -1 ? text : text.slice(slash + 1)
    }

    function shortRepoLabel(path) {
      const parts = String(path || '').split(/[\\/]+/).filter(Boolean)
      return parts.length > 0 ? parts[parts.length - 1] : path
    }

    async function apiGet(route, params) {
      const search = new URLSearchParams()
      for (const [key, value] of Object.entries(params || {})) {
        if (value !== undefined && value !== null && value !== '') search.set(key, String(value))
      }
      const suffix = search.toString()
      const response = await fetch(route + (suffix === '' ? '' : '?' + suffix), {
        headers: { accept: 'application/json' },
      })
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new Error('HTTP ' + response.status)
      }
      if (!payload || payload.ok !== true) {
        throw new Error(payload && payload.error ? payload.error : '请求失败（HTTP ' + response.status + '）')
      }
      return payload
    }

    async function apiPost(route, body) {
      const response = await fetch(route, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      })
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new Error('HTTP ' + response.status)
      }
      if (!payload || payload.ok !== true) {
        throw new Error(payload && payload.error ? payload.error : '请求失败（HTTP ' + response.status + '）')
      }
      return payload
    }

    // ── icons ────────────────────────────────────────────────────────────────

    const ICON_PATHS = {
      folder: ['M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
      folderOpen: ['M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v1H5a2 2 0 0 0-2 2z', 'M3 10h18l-2 9H5z'],
      file: ['M6 3h8l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M14 3v5h5'],
      search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M20 20l-4-4'],
      back: ['M15 6 9 12l6 6'],
      refresh: ['M20 12a8 8 0 1 1-2.3-5.7', 'M20 4v5h-5'],
      code: ['M9 7 4 12l5 5', 'M15 7l5 5-5 5', 'M13 4l-2 16'],
      chevron: ['m9 5 7 7-7 7'],
      chevronDown: ['m6 9 6 6 6-6'],
      panelLeft: ['M4 4h16v16H4z', 'M9 4v16'],
      gitBranch: ['M7 4v10a3 3 0 0 0 3 3h4', 'M7 4a2 2 0 1 0 0-.01', 'M17 6a2 2 0 1 0 0-.01', 'M17 6v4a3 3 0 0 1-3 3'],
      check: ['m5 12 4 4L19 6'],
      warning: ['M12 3 2 20h20z', 'M12 9v4', 'M12 16h.01'],
      expand: ['M4 9V4h5', 'M20 9V4h-5', 'M4 15v5h5', 'M20 15v5h-5'],
    }

    function Icon(props) {
      const size = props.size || 16
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        className: 'dsh-ide-kit-icon',
      }, (ICON_PATHS[props.name] || ICON_PATHS.file).map((d, index) => h('path', { key: index, d: d })))
    }

    // ── themed dropdown ──────────────────────────────────────────────────────

    /**
     * A single-select drawn by this panel: a button that opens a listbox. The
     * native `<select>` renders a system menu that cannot follow the theme.
     * @param {object} props - value, options (`{ value, label, badge? }`), onChange, disabled, ariaLabel, icon, placeholder, emptyLabel, block.
     * @returns a button with a portaled, viewport-positioned menu while open.
     */
    function Dropdown(props) {
      const [open, setOpen] = useState(false)
      const [rect, setRect] = useState(null)
      const wrapRef = useRef(null)
      const menuRef = useRef(null)
      const options = Array.isArray(props.options) ? props.options : []
      const selected = options.find(function (option) { return option.value === props.value }) || null

      useEffect(function () {
        if (!open || typeof document === 'undefined') {
          setRect(null)
          return undefined
        }
        const inside = function (target) {
          for (const node of [wrapRef.current, menuRef.current]) {
            if (node && typeof node.contains === 'function' && node.contains(target)) return true
          }
          return false
        }
        const onPointerDown = function (event) {
          if (!inside(event.target)) setOpen(false)
        }
        const onKeyDown = function (event) {
          if (event.key === 'Escape') setOpen(false)
        }
        const measure = function () {
          const node = wrapRef.current
          if (!node || typeof node.getBoundingClientRect !== 'function') return
          const box = node.getBoundingClientRect()
          const width = props.block ? box.width : Math.max(box.width, 180)
          const viewport = typeof window !== 'undefined' ? window.innerWidth || 0 : 0
          const left = viewport > 0 ? Math.max(8, Math.min(box.left, viewport - width - 8)) : box.left
          setRect({ top: box.bottom + 4, left: left, width: width })
        }
        measure()
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown)
        if (typeof window !== 'undefined') {
          window.addEventListener('resize', measure)
          window.addEventListener('scroll', measure, true)
        }
        return function () {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown)
          if (typeof window !== 'undefined') {
            window.removeEventListener('resize', measure)
            window.removeEventListener('scroll', measure, true)
          }
        }
      }, [open])

      const menu = open ? h('div', {
        className: 'dsh-ide-kit-dd-menu',
        role: 'listbox',
        'aria-label': props.ariaLabel,
        ref: menuRef,
        style: rect
          ? { position: 'fixed', top: rect.top + 'px', left: rect.left + 'px', minWidth: rect.width + 'px' }
          : { position: 'fixed', visibility: 'hidden' },
      },
        options.length === 0
          ? h('div', { className: 'dsh-ide-kit-dd-empty' }, props.emptyLabel || '没有可选项')
          : options.map(function (option) {
            const active = option.value === props.value
            return h('button', {
              key: option.value,
              type: 'button',
              role: 'option',
              'aria-selected': active ? 'true' : 'false',
              className: 'dsh-ide-kit-dd-item' + (active ? ' dsh-ide-kit-dd-item-selected' : ''),
              onClick: function () {
                setOpen(false)
                if (!active && typeof props.onChange === 'function') props.onChange(option.value)
              },
            },
              h('span', { className: 'dsh-ide-kit-dd-check' }, active ? h(Icon, { name: 'check', size: 12 }) : null),
              h('span', { className: 'dsh-ide-kit-dd-label' }, option.label),
              option.badge ? h('span', { className: 'dsh-ide-kit-dd-badge' }, option.badge) : null,
            )
          }),
      ) : null

      return h('div', { className: 'dsh-ide-kit-dd' + (props.block ? ' dsh-ide-kit-dd-block' : ''), ref: wrapRef },
        h('button', {
          type: 'button',
          className: 'dsh-ide-kit-dd-btn' + (open ? ' dsh-ide-kit-dd-btn-open' : ''),
          disabled: props.disabled === true,
          'aria-haspopup': 'listbox',
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': props.ariaLabel,
          title: props.title,
          onClick: function () { setOpen(function (value) { return !value }) },
          onKeyDown: function (event) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              setOpen(true)
            }
          },
        },
          props.icon ? h(Icon, { name: props.icon, size: 12 }) : null,
          h('span', { className: 'dsh-ide-kit-dd-value' }, selected ? selected.label : (props.placeholder || '请选择')),
          h('span', { className: 'dsh-ide-kit-dd-caret' + (open ? ' dsh-ide-kit-dd-caret-open' : '') }, h(Icon, { name: 'chevronDown', size: 12 })),
        ),
        menu && createPortal && typeof document !== 'undefined' ? createPortal(menu, document.body) : menu,
      )
    }

    // ── unified diff parsing for the host DiffBlock ──────────────────────────

    /**
     * Parse a unified patch into `{ path, oldText, newText }` hunks, the shape
     * the host DiffBlock renders. Headers are consumed, not shown as content.
     * Multi-hunk files become consecutive entries for the same path, which the
     * host renders with an ellipsis between hunks.
     */
    function parseUnifiedPatch(patch) {
      const result = []
      const lines = String(patch || '').replace(/\r\n/g, '\n').split('\n')
      let path = null
      let oldPath = null
      let oldLines = []
      let newLines = []
      let inHunk = false

      function flush() {
        if (!inHunk || path === null) return
        // The patch's terminating blank line is a separator, not a content line.
        if (oldLines.length > 0 && oldLines[oldLines.length - 1] === '') oldLines.pop()
        if (newLines.length > 0 && newLines[newLines.length - 1] === '') newLines.pop()
        result.push({
          path,
          oldText: oldLines.join('\n'),
          newText: newLines.join('\n'),
        })
      }

      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]
        if (line.startsWith('diff --git ')) {
          flush()
          inHunk = false
          path = null
          oldPath = null
          continue
        }
        if (line.startsWith('@@')) {
          flush()
          inHunk = true
          oldLines = []
          newLines = []
          continue
        }
        if (line.startsWith('--- a/')) {
          oldPath = line.slice('--- a/'.length)
          continue
        }
        if (line.startsWith('--- /dev/null')) {
          oldPath = null
          continue
        }
        if (line.startsWith('+++ b/')) {
          path = line.slice('+++ b/'.length)
          if (path === '/dev/null') path = oldPath
          continue
        }
        if (line.startsWith('+++ /dev/null')) {
          path = oldPath
          continue
        }
        if (!inHunk) continue
        if (line.startsWith('index ')) {
          flush()
          inHunk = false
          continue
        }
        if (line.startsWith('+')) {
          newLines.push(line.slice(1))
          continue
        }
        if (line.startsWith('-')) {
          oldLines.push(line.slice(1))
          continue
        }
        if (line.startsWith(' ')) {
          oldLines.push(line.slice(1))
          newLines.push(line.slice(1))
          continue
        }
        if (line.startsWith('\\')) continue
        if (line === '') {
          oldLines.push('')
          newLines.push('')
        }
      }
      flush()
      return result
    }

    // ── diff ────────────────────────────────────────────────────────────────

    function patchLineClass(line) {
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')
        || line.startsWith('index ') || line.startsWith('new file') || line.startsWith('deleted file')
        || line.startsWith('similarity ') || line.startsWith('rename ') || line.startsWith('copy ')
        || line.startsWith('Binary files')) return 'meta'
      if (line.startsWith('@@')) return 'hunk'
      if (line.startsWith('+')) return 'add'
      if (line.startsWith('-')) return 'del'
      return 'ctx'
    }

    function DiffView(props) {
      if (props.loading) return h('div', { className: 'dsh-ide-kit-empty' }, '正在加载 diff…')
      if (props.error) return h('div', { className: 'dsh-ide-kit-error dsh-ide-kit-error-inline', role: 'alert' }, props.error)
      if (!props.text || props.text.trim() === '') return h('div', { className: 'dsh-ide-kit-empty' }, '没有差异')

      if (DiffBlock) {
        const diffs = parseUnifiedPatch(props.text)
        if (diffs.length > 0) {
          return h('div', { className: 'dsh-ide-kit-diff-host' },
            h(DiffBlock, {
              diffs,
              maxLines: 400,
              labels: {
                codeLabel: 'diff',
                wrapLabel: '自动换行',
                unwrapLabel: '不换行',
                copy: '复制',
                copied: '已复制',
                collapseAria: '收起 diff',
                expandAria: function (hidden) { return '展开隐藏的 ' + hidden + ' 行' },
                collapse: '收起',
                expand: function (hidden) { return '展开 ' + hidden + ' 行' },
              },
            }),
          )
        }
      }

      const lines = props.text.split('\n')
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
      return h('div', { className: 'dsh-ide-kit-diff-lines' }, lines.map(function (line, index) {
        return h('div', { key: index, className: 'dsh-ide-kit-diff-line dsh-ide-kit-diff-' + patchLineClass(line) }, line === '' ? ' ' : line)
      }))
    }

    // ── file explorer ────────────────────────────────────────────────────────

    function buildFileTree(paths) {
      const root = { name: '', path: '', dirs: new Map(), files: [] }
      for (const path of paths) {
        const segments = String(path).split('/').filter(Boolean)
        if (segments.length === 0) continue
        let node = root
        let acc = ''
        for (let index = 0; index < segments.length - 1; index += 1) {
          const name = segments[index]
          acc = acc === '' ? name : acc + '/' + name
          if (!node.dirs.has(name)) node.dirs.set(name, { name: name, path: acc, dirs: new Map(), files: [] })
          node = node.dirs.get(name)
        }
        node.files.push({ name: segments[segments.length - 1], path: path })
      }
      return root
    }

    function InlineCreateInput(props) {
      const wrapRef = useRef(null)
      const inputRef = useRef(null)
      useEffect(function () {
        const el = inputRef.current
        if (el && typeof el.focus === 'function') {
          el.focus()
          if (typeof el.setSelectionRange === 'function') {
            const len = String(el.value || '').length
            el.setSelectionRange(len, len)
          }
        }
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
        const onPointerDown = function (event) {
          const node = wrapRef.current
          if (node && typeof node.contains === 'function' && node.contains(event.target)) return
          if (typeof props.onCancel === 'function') props.onCancel()
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        return function () { document.removeEventListener('pointerdown', onPointerDown, true) }
      }, [])
      return h('div', { ref: wrapRef, className: 'dsh-ide-kit-create-row', style: props.indent ? { paddingLeft: props.indent + 'px' } : undefined },
        h('input', {
          ref: inputRef,
          className: 'dsh-ide-kit-input',
          value: props.value,
          placeholder: props.placeholder || '输入文件名，按回车创建',
          'aria-label': props.ariaLabel || '新文件路径',
          onChange: function (event) { props.onChange(event.target.value) },
          onKeyDown: function (event) {
            if (event.key === 'Enter') { event.preventDefault(); props.onSubmit() }
            if (event.key === 'Escape') { event.preventDefault(); props.onCancel() }
          },
        }),
        h('button', {
          type: 'button',
          className: 'dsh-ide-kit-btn dsh-ide-kit-btn-primary',
          disabled: String(props.value || '').trim() === '',
          onClick: props.onSubmit,
        }, '创建'),
        h('button', {
          type: 'button',
          className: 'dsh-ide-kit-icon-btn',
          title: '取消',
          'aria-label': '取消新建文件',
          onClick: props.onCancel,
        }, '×'),
      )
    }

    function TreeNode(props) {
      const [open, setOpen] = useState(props.depth === 0)
      const node = props.node
      const creatingHere = props.creatingDir === node.path
      const creatingDescendant = typeof props.creatingDir === 'string' && props.creatingDir.startsWith(node.path + '/')
      const expanded = open || creatingHere || creatingDescendant
      const dirs = Array.from(node.dirs.values()).sort(function (a, b) { return a.name.localeCompare(b.name) })
      const files = node.files.slice().sort(function (a, b) { return a.name.localeCompare(b.name) })
      const padding = 8 + props.depth * 14
      return h('div', { className: 'dsh-ide-kit-tree-node' },
        h('div', { className: 'dsh-ide-kit-tree-dir-wrap' },
          h('button', {
            type: 'button',
            className: 'dsh-ide-kit-tree-row dsh-ide-kit-tree-dir',
            style: { paddingLeft: padding + 'px' },
            onClick: function () { setOpen(!open) },
            title: node.path || node.name,
            'aria-expanded': expanded,
          },
            h('span', { className: 'dsh-ide-kit-tree-chevron' + (expanded ? ' dsh-ide-kit-tree-chevron-open' : '') }, '▸'),
            h(Icon, { name: expanded ? 'folderOpen' : 'folder', size: 14 }),
            h('span', { className: 'dsh-ide-kit-tree-name' }, node.name),
          ),
          typeof props.onStartCreateIn === 'function' ? h('button', {
            type: 'button',
            className: 'dsh-ide-kit-tree-add',
            title: '在 ' + node.path + ' 下新建文件',
            'aria-label': '在 ' + node.path + ' 下新建文件',
            onClick: function (event) {
              if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
              setOpen(true)
              props.onStartCreateIn(node.path)
            },
          }, '+') : null,
        ),
        expanded ? h('div', { className: 'dsh-ide-kit-tree-children' },
          creatingHere ? h(InlineCreateInput, {
            value: props.newName,
            indent: padding + 14,
            placeholder: '在 ' + node.name + '/ 中新建文件…',
            ariaLabel: '在 ' + node.path + ' 下新建文件',
            onChange: props.onNewNameChange,
            onSubmit: props.onSubmitCreate,
            onCancel: props.onCancelCreate,
          }) : null,
          dirs.map(function (dir) {
            return h(TreeNode, {
              key: 'd:' + dir.name,
              node: dir,
              depth: props.depth + 1,
              activePath: props.activePath,
              onOpen: props.onOpen,
              creatingDir: props.creatingDir,
              newName: props.newName,
              onNewNameChange: props.onNewNameChange,
              onStartCreateIn: props.onStartCreateIn,
              onSubmitCreate: props.onSubmitCreate,
              onCancelCreate: props.onCancelCreate,
            })
          }),
          files.map(function (file) {
            return h('button', {
              key: 'f:' + file.path,
              type: 'button',
              className: 'dsh-ide-kit-tree-row' + (props.activePath === file.path ? ' dsh-ide-kit-tree-row-active' : ''),
              style: { paddingLeft: (padding + 16) + 'px' },
              title: file.path,
              onClick: function () { props.onOpen(file.path) },
            },
              h(Icon, { name: 'file', size: 13 }),
              h('span', { className: 'dsh-ide-kit-tree-name' }, file.name),
            )
          }),
        ) : null,
      )
    }

    function LazyDirNode(props) {
      const entry = props.entry
      const creatingHere = props.creatingDir === entry.path
      const creatingDescendant = typeof props.creatingDir === 'string' && props.creatingDir.startsWith(entry.path + '/')
      const expanded = Boolean(props.expandedDirs && props.expandedDirs[entry.path]) || creatingHere || creatingDescendant
      const children = props.dirEntries && Array.isArray(props.dirEntries[entry.path]) ? props.dirEntries[entry.path] : null
      const loading = Boolean(props.loadingDirs && props.loadingDirs[entry.path])
      const padding = 8 + props.depth * 14
      const ignoredClass = entry.ignored ? ' dsh-ide-kit-tree-ignored' : ''
      return h('div', { className: 'dsh-ide-kit-tree-node' },
        h('div', { className: 'dsh-ide-kit-tree-dir-wrap' },
          h('button', {
            type: 'button',
            className: 'dsh-ide-kit-tree-row dsh-ide-kit-tree-dir' + ignoredClass,
            style: { paddingLeft: padding + 'px' },
            onClick: function () { if (typeof props.onToggleDir === 'function') props.onToggleDir(entry.path) },
            title: entry.path + (entry.ignored ? '（已被 Git 忽略）' : ''),
            'aria-expanded': expanded,
          },
            h('span', { className: 'dsh-ide-kit-tree-chevron' + (expanded ? ' dsh-ide-kit-tree-chevron-open' : '') }, '▸'),
            h(Icon, { name: expanded ? 'folderOpen' : 'folder', size: 14 }),
            h('span', { className: 'dsh-ide-kit-tree-name' }, entry.name),
          ),
          typeof props.onStartCreateIn === 'function' ? h('button', {
            type: 'button',
            className: 'dsh-ide-kit-tree-add',
            title: '在 ' + entry.path + ' 下新建文件',
            'aria-label': '在 ' + entry.path + ' 下新建文件',
            onClick: function (event) {
              if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
              if (typeof props.onToggleDir === 'function') props.onToggleDir(entry.path, true)
              props.onStartCreateIn(entry.path)
            },
          }, '+') : null,
        ),
        expanded ? h('div', { className: 'dsh-ide-kit-tree-children' },
          creatingHere ? h(InlineCreateInput, {
            value: props.newName,
            indent: padding + 14,
            placeholder: '在 ' + entry.name + '/ 中新建文件…',
            ariaLabel: '在 ' + entry.path + ' 下新建文件',
            onChange: props.onNewNameChange,
            onSubmit: props.onSubmitCreate,
            onCancel: props.onCancelCreate,
          }) : null,
          children === null
            ? h('div', { className: 'dsh-ide-kit-tree-loading', style: { paddingLeft: (padding + 16) + 'px' } }, loading ? '加载中…' : '')
            : children.length === 0
              ? h('div', { className: 'dsh-ide-kit-tree-loading', style: { paddingLeft: (padding + 16) + 'px' } }, '（空目录）')
              : children.map(function (child) {
                if (child.type === 'directory') {
                  return h(LazyDirNode, {
                    key: 'd:' + child.path,
                    entry: child,
                    depth: props.depth + 1,
                    dirEntries: props.dirEntries,
                    expandedDirs: props.expandedDirs,
                    loadingDirs: props.loadingDirs,
                    onToggleDir: props.onToggleDir,
                    activePath: props.activePath,
                    onOpen: props.onOpen,
                    creatingDir: props.creatingDir,
                    newName: props.newName,
                    onNewNameChange: props.onNewNameChange,
                    onStartCreateIn: props.onStartCreateIn,
                    onSubmitCreate: props.onSubmitCreate,
                    onCancelCreate: props.onCancelCreate,
                  })
                }
                return h('button', {
                  key: 'f:' + child.path,
                  type: 'button',
                  className: 'dsh-ide-kit-tree-row'
                    + (props.activePath === child.path ? ' dsh-ide-kit-tree-row-active' : '')
                    + (child.ignored ? ' dsh-ide-kit-tree-ignored' : ''),
                  style: { paddingLeft: (padding + 16) + 'px' },
                  title: child.path + (child.ignored ? '（已被 Git 忽略）' : ''),
                  onClick: function () { props.onOpen(child.path) },
                },
                  h(Icon, { name: 'file', size: 13 }),
                  h('span', { className: 'dsh-ide-kit-tree-name' }, child.name),
                )
              }),
        ) : null,
      )
    }

    function FileExplorer(props) {
      const [filter, setFilter] = useState('')
      // creatingDir: null (closed), '' (root / full path in top bar), or 'dir/sub' (inline inside that folder).
      const [creatingDir, setCreatingDir] = useState(null)
      const [newName, setNewName] = useState('')
      const query = filter.trim().toLowerCase()
      const files = props.files || []
      const rootEntries = props.dirEntries && Array.isArray(props.dirEntries['']) ? props.dirEntries[''] : null
      const useLazyTree = query === '' && rootEntries !== null
      const shown = query === '' ? files : files.filter(function (path) { return path.toLowerCase().includes(query) })
      const tree = useMemo(function () { return useLazyTree ? null : buildFileTree(shown) }, [useLazyTree, shown])

      function startCreateAtTop() {
        if (creatingDir === '') {
          setCreatingDir(null)
          setNewName('')
          return
        }
        // Pre-fill the active file's directory so creating a sibling file takes only the filename.
        const active = typeof props.activePath === 'string' ? props.activePath : ''
        const slash = active.lastIndexOf('/')
        const prefix = slash > 0 ? active.slice(0, slash + 1) : ''
        setCreatingDir('')
        setNewName(prefix)
      }

      function startCreateInDir(dirPath) {
        setCreatingDir(dirPath)
        setNewName('')
      }

      function cancelCreate() {
        setCreatingDir(null)
        setNewName('')
      }

      function submitCreate() {
        const trimmed = newName.trim().replace(/^\/+/, '')
        if (!trimmed || typeof props.onCreate !== 'function') return
        const fullPath = creatingDir ? (creatingDir + '/' + trimmed) : trimmed
        setCreatingDir(null)
        setNewName('')
        props.onCreate(fullPath)
      }

      const emptyWorkspace = useLazyTree ? rootEntries.length === 0 : shown.length === 0

      return h('div', { className: 'dsh-ide-kit-side-inner' },
        h('div', { className: 'dsh-ide-kit-side-head' },
          h('span', { className: 'dsh-ide-kit-side-title' }, '资源管理器'),
          files.length > 0 ? h('span', { className: 'dsh-ide-kit-count' }, String(files.length) + (props.truncated ? '+' : '')) : null,
          typeof props.onCreate === 'function' ? h('button', {
            type: 'button',
            className: 'dsh-ide-kit-icon-btn dsh-ide-kit-side-add',
            title: '新建文件（默认预填当前文件所在目录）',
            'aria-label': '新建文件',
            onClick: startCreateAtTop,
          }, '+') : null,
        ),
        creatingDir === '' ? h(InlineCreateInput, {
          value: newName,
          placeholder: '新文件路径，如 src/foo.js',
          ariaLabel: '新文件路径',
          onChange: setNewName,
          onSubmit: submitCreate,
          onCancel: cancelCreate,
        }) : null,
        h('div', { className: 'dsh-ide-kit-side-filter' },
          h(Icon, { name: 'search', size: 13 }),
          h('input', {
            className: 'dsh-ide-kit-filter-input',
            value: filter,
            placeholder: '筛选文件…',
            'aria-label': '筛选文件',
            onChange: function (event) { setFilter(event.target.value) },
          }),
        ),
        h('div', { className: 'dsh-ide-kit-tree' },
          query !== '' && props.truncated ? h('div', { className: 'dsh-ide-kit-tree-hint', role: 'status' }, '工作区文件超过 ' + files.length + ' 个，筛选仅覆盖前 ' + files.length + ' 个，其余文件请直接在目录树展开查看。') : null,
          props.loading && rootEntries === null && files.length === 0
            ? h('div', { className: 'dsh-ide-kit-empty' }, '正在加载文件…')
            : emptyWorkspace
              ? h('div', { className: 'dsh-ide-kit-empty' },
                query === '' ? '工作区没有文件' : '没有匹配的文件',
                filter.trim() !== '' && typeof props.onCreate === 'function' ? h('div', { className: 'dsh-ide-kit-empty-create' },
                  h('button', {
                    type: 'button',
                    className: 'dsh-ide-kit-btn dsh-ide-kit-btn-primary',
                    onClick: function () {
                      const target = filter.trim().replace(/^\/+/, '')
                      setFilter('')
                      props.onCreate(target)
                    },
                  }, '新建 ' + filter.trim()),
                ) : null,
              )
              : (useLazyTree
                ? h('div', null, rootEntries.map(function (entry) {
                  if (entry.type === 'directory') {
                    return h(LazyDirNode, {
                      key: 'd:' + entry.path,
                      entry: entry,
                      depth: 0,
                      dirEntries: props.dirEntries,
                      expandedDirs: props.expandedDirs,
                      loadingDirs: props.loadingDirs,
                      onToggleDir: props.onToggleDir,
                      activePath: props.activePath,
                      onOpen: props.onOpen,
                      creatingDir: creatingDir,
                      newName: newName,
                      onNewNameChange: setNewName,
                      onStartCreateIn: typeof props.onCreate === 'function' ? startCreateInDir : undefined,
                      onSubmitCreate: submitCreate,
                      onCancelCreate: cancelCreate,
                    })
                  }
                  return h('button', {
                    key: 'f:' + entry.path,
                    type: 'button',
                    className: 'dsh-ide-kit-tree-row'
                      + (props.activePath === entry.path ? ' dsh-ide-kit-tree-row-active' : '')
                      + (entry.ignored ? ' dsh-ide-kit-tree-ignored' : ''),
                    onClick: function () { props.onOpen(entry.path) },
                    title: entry.path + (entry.ignored ? '（已被 Git 忽略）' : ''),
                  },
                    h(Icon, { name: 'file', size: 13 }),
                    h('span', { className: 'dsh-ide-kit-tree-name' }, entry.name),
                  )
                }))
                : (query === ''
                  ? h('div', null,
                    Array.from(tree.dirs.values()).sort(function (a, b) { return a.name.localeCompare(b.name) }).map(function (dir) {
                      return h(TreeNode, {
                        key: 'd:' + dir.name,
                        node: dir,
                        depth: 0,
                        activePath: props.activePath,
                        onOpen: props.onOpen,
                        creatingDir: creatingDir,
                        newName: newName,
                        onNewNameChange: setNewName,
                        onStartCreateIn: typeof props.onCreate === 'function' ? startCreateInDir : undefined,
                        onSubmitCreate: submitCreate,
                        onCancelCreate: cancelCreate,
                      })
                    }),
                    tree.files.slice().sort(function (a, b) { return a.name.localeCompare(b.name) }).map(function (file) {
                      return h('button', {
                        key: 'f:' + file.path,
                        type: 'button',
                        className: 'dsh-ide-kit-tree-row' + (props.activePath === file.path ? ' dsh-ide-kit-tree-row-active' : ''),
                        onClick: function () { props.onOpen(file.path) },
                        title: file.path,
                      },
                        h(Icon, { name: 'file', size: 13 }),
                        h('span', { className: 'dsh-ide-kit-tree-name' }, file.name),
                      )
                    }),
                  )
                  : shown.slice(0, 300).map(function (path) {
                    return h('button', {
                      key: path,
                      type: 'button',
                      className: 'dsh-ide-kit-tree-row dsh-ide-kit-tree-result' + (props.activePath === path ? ' dsh-ide-kit-tree-row-active' : ''),
                      onClick: function () { props.onOpen(path) },
                      title: path,
                    }, h(Icon, { name: 'file', size: 13 }), h('span', { className: 'dsh-ide-kit-tree-name' }, path))
                  }))),
        ),
      )
    }

    // ── lightweight syntax highlighting & line reference ────────────────────

    const HIGHLIGHT_MAX_CHARS = 200000

    function langForPath(path) {
      const lower = String(path || '').toLowerCase()
      const base = basename(lower)
      if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'docker'
      if (base === 'makefile' || base === 'gnumakefile' || lower.endsWith('.mk')) return 'sh'
      if (base === '.env' || base.startsWith('.env.')) return 'ini'
      const dot = base.lastIndexOf('.')
      const ext = dot === -1 ? '' : base.slice(dot + 1)
      if (['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx'].includes(ext)) return 'js'
      if (ext === 'json' || ext === 'jsonc') return 'json'
      if (['py', 'pyi'].includes(ext)) return 'py'
      if (ext === 'rb') return 'rb'
      if (['sh', 'bash', 'zsh'].includes(ext)) return 'sh'
      if (['css', 'scss', 'less'].includes(ext)) return 'css'
      if (['html', 'htm', 'xml', 'svg'].includes(ext)) return 'html'
      if (['yml', 'yaml'].includes(ext)) return 'yaml'
      if (['toml', 'ini', 'cfg', 'conf', 'properties', 'env'].includes(ext)) return 'ini'
      if (['md', 'markdown'].includes(ext)) return 'md'
      if (['go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cs', 'php'].includes(ext)) return 'clike'
      if (ext === 'sql') return 'sql'
      return null
    }

    const TOKEN_RULES = {
      js: /\/\/[^\n]*|\/\*[\s\S]*?\*\/|`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:async|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|false|finally|for|from|function|if|implements|import|in|instanceof|interface|let|new|null|of|package|private|protected|public|readonly|return|static|super|switch|this|throw|true|try|type|typeof|undefined|var|void|while|yield)\b|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b/gi,
      clike: /\/\/[^\n]*|\/\*[\s\S]*?\*\/|`[^`]*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@[A-Za-z_][A-Za-z0-9_]*|#\[[^\]]+\]|\b(?:as|async|await|bool|break|case|catch|char|class|const|continue|default|defer|do|double|echo|else|enum|extends|extern|false|final|finally|float|fn|for|foreach|func|function|go|if|impl|implements|import|in|instanceof|int|interface|let|long|loop|match|mod|mut|namespace|new|nil|null|override|package|private|protected|pub|public|range|record|ref|return|sealed|select|self|Self|short|signed|sizeof|static|struct|super|switch|synchronized|template|this|throw|throws|trait|true|try|type|typedef|typename|uint|unsafe|unsigned|use|using|val|var|virtual|void|volatile|where|while)\b|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b/g,
      py: /#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:and|as|assert|async|await|break|class|continue|def|del|elif|else|except|False|finally|for|from|global|if|import|in|is|lambda|None|nonlocal|not|or|pass|raise|return|True|try|while|with|yield)\b|\b\d+(?:\.\d+)?\b/g,
      rb: /#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:alias|and|begin|break|case|class|def|do|else|elsif|end|ensure|false|for|if|in|module|next|nil|not|or|redo|rescue|require|require_relative|retry|return|self|super|then|true|undef|unless|until|when|while|yield)\b|\b\d+(?:\.\d+)?\b/g,
      sh: /#[^\n]*|"(?:\\.|[^"\\])*"|'[^']*'|\$[A-Za-z_][A-Za-z0-9_]*|\$\{[^}]+\}|\b(?:case|do|done|elif|else|esac|export|fi|for|function|if|in|local|readonly|return|then|unset|until|while)\b|\b\d+\b/g,
      docker: /#[^\n]*|"(?:\\.|[^"\\])*"|'[^']*'|^\s*(?:FROM|AS|RUN|CMD|LABEL|MAINTAINER|EXPOSE|ENV|ADD|COPY|ENTRYPOINT|VOLUME|USER|WORKDIR|ARG|ONBUILD|STOPSIGNAL|HEALTHCHECK|SHELL)\b|\$\{?[\w]+\}?/gim,
      ini: /[;#][^\n]*|^\s*\[[^\]]+\]|"(?:\\.|[^"\\])*"|'[^']*'|^\s*[A-Za-z0-9_.-]+(?=\s*=)|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?\b/gm,
      json: /"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g,
      css: /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@[a-z-]+|--[a-z0-9-]+|#[0-9a-f]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|s|ms|deg|fr)?\b/gi,
      html: /<!--[\s\S]*?-->|[#$]\{[^}\n]+\}|<\/?[a-zA-Z][a-zA-Z0-9:-]*|\/?>|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b[a-zA-Z-:]+(?==)/g,
      yaml: /#[^\n]*|"(?:\\.|[^"\\])*"|'[^']*'|^[ \t-]*[A-Za-z0-9_.-]+(?=\s*:)|\b(?:true|false|null|yes|no)\b|-?\b\d+(?:\.\d+)?\b/gm,
      md: /^#{1,6} [^\n]*|```[^\n]*|`[^`\n]+`|\*\*[^*\n]+\*\*/gm,
      sql: /--[^\n]*|\/\*[\s\S]*?\*\/|[#$]\{[^}\n]+\}|#[^\n]*|'(?:''|[^'])*'|`[^`\n]+`|"(?:""|[^"\n])*"|:[A-Za-z_][A-Za-z0-9_]*|\$\d+|\b(?:ADD|AFTER|ALL|ALTER|ANALYZE|AND|AS|ASC|AUTO_INCREMENT|BEFORE|BEGIN|BETWEEN|BY|CASCADE|CASE|CHARACTER|CHARSET|CHECK|COLLATE|COLUMN|COMMENT|COMMIT|CONFLICT|CONSTRAINT|CREATE|CROSS|CURRENT_DATE|CURRENT_TIMESTAMP|DATABASE|DEFAULT|DELETE|DESC|DISTINCT|DO|DROP|ELSE|END|ENGINE|EXCEPT|EXISTS|EXPLAIN|FALSE|FOREIGN|FROM|FULL|FUNCTION|GRANT|GROUP|HAVING|IF|ILIKE|IN|INDEX|INNER|INSERT|INTERSECT|INTO|IS|JOIN|KEY|LEFT|LIKE|LIMIT|LOCK|MATERIALIZED|NATURAL|NOT|NOTHING|NULL|OFFSET|ON|OR|ORDER|OUTER|OVER|PARTITION|PRIMARY|PROCEDURE|RECURSIVE|REFERENCES|RENAME|REPLACE|RESTRICT|RETURNING|REVOKE|RIGHT|ROLLBACK|ROW|ROWS|SCHEMA|SELECT|SET|SHOW|SIMILAR|START|TABLE|TEMPORARY|THEN|TO|TRANSACTION|TRIGGER|TRUE|TRUNCATE|UNION|UNIQUE|UNSIGNED|UPDATE|USE|USING|VALUES|VIEW|WHEN|WHERE|WINDOW|WITH)\b|\b(?:BIGINT|BIGSERIAL|BINARY|BIT|BLOB|BOOL|BOOLEAN|BYTEA|CHAR|CLOB|DATE|DATETIME|DECIMAL|DOUBLE|ENUM|FLOAT|INT|INTEGER|INTERVAL|JSON|JSONB|LONGBLOB|LONGTEXT|MEDIUMINT|MEDIUMTEXT|NUMERIC|NVARCHAR|REAL|SERIAL|SMALLINT|TEXT|TIME|TIMESTAMP|TIMESTAMPTZ|TINYINT|UUID|VARBINARY|VARCHAR)\b|\b(?:ABS|AVG|CAST|CEIL|CHAR_LENGTH|COALESCE|CONCAT|CONCAT_WS|CONVERT|COUNT|DATEDIFF|DATE_FORMAT|DATE_TRUNC|DENSE_RANK|EXTRACT|FIRST_VALUE|FLOOR|GROUP_CONCAT|IFNULL|JSONB_EXTRACT_PATH|JSON_AGG|JSON_EXTRACT|LAG|LAST_VALUE|LEAD|LENGTH|LOWER|LTRIM|MAX|MIN|NOW|NULLIF|NVL|RANK|ROUND|ROW_NUMBER|RTRIM|STRING_AGG|SUBSTR|SUBSTRING|SUM|TIMESTAMPDIFF|TRIM|UPPER)(?=\s*\()|\b\d+(?:\.\d+)?\b/gi,
    }

    const SQL_TYPES_AND_FNS = /^(?:BIGINT|BIGSERIAL|BINARY|BIT|BLOB|BOOL|BOOLEAN|BYTEA|CHAR|CLOB|DATE|DATETIME|DECIMAL|DOUBLE|ENUM|FLOAT|INT|INTEGER|INTERVAL|JSON|JSONB|LONGBLOB|LONGTEXT|MEDIUMINT|MEDIUMTEXT|NUMERIC|NVARCHAR|REAL|SERIAL|SMALLINT|TEXT|TIME|TIMESTAMP|TIMESTAMPTZ|TINYINT|UUID|VARBINARY|VARCHAR|ABS|AVG|CAST|CEIL|CHAR_LENGTH|COALESCE|CONCAT|CONCAT_WS|CONVERT|COUNT|DATEDIFF|DATE_FORMAT|DATE_TRUNC|DENSE_RANK|EXTRACT|FIRST_VALUE|FLOOR|GROUP_CONCAT|IFNULL|JSONB_EXTRACT_PATH|JSON_AGG|JSON_EXTRACT|LAG|LAST_VALUE|LEAD|LENGTH|LOWER|LTRIM|MAX|MIN|NOW|NULLIF|NVL|RANK|ROUND|ROW_NUMBER|RTRIM|STRING_AGG|SUBSTR|SUBSTRING|SUM|TIMESTAMPDIFF|TRIM|UPPER)$/i

    function classifyToken(lang, token) {
      if (lang === 'json') {
        if (token.startsWith('"')) return 'str'
        if (/^-?\d/.test(token)) return 'num'
        return 'kw'
      }
      if (lang === 'md') {
        if (token.startsWith('#')) return 'kw'
        if (token.startsWith('`')) return 'str'
        return 'attr'
      }
      if (lang === 'html') {
        if (token.startsWith('<!--')) return 'cmt'
        if (token.startsWith('#{') || token.startsWith('${')) return 'attr'
        if (token.startsWith('<') || token.endsWith('>')) return 'kw'
        if (token.startsWith('"') || token.startsWith("'")) return 'str'
        return 'attr'
      }
      if (lang === 'sql') {
        if (token.startsWith('--') || token.startsWith('/*') || (token.startsWith('#') && !token.startsWith('#{'))) return 'cmt'
        if (token.startsWith("'")) return 'str'
        if (token.startsWith('`') || token.startsWith('"') || token.startsWith('#{') || token.startsWith('${') || token.startsWith(':') || token.startsWith('$')) return 'attr'
        if (/^\d/.test(token)) return 'num'
        if (SQL_TYPES_AND_FNS.test(token)) return 'type'
        return 'kw'
      }
      if (lang === 'clike') {
        if (token.startsWith('//') || token.startsWith('/*')) return 'cmt'
        if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) return 'str'
        if (token.startsWith('@') || token.startsWith('#[')) return 'attr'
        if (/^\d/.test(token)) return 'num'
        return 'kw'
      }
      if (lang === 'css') {
        if (token.startsWith('/*')) return 'cmt'
        if (token.startsWith('"') || token.startsWith("'")) return 'str'
        if (token.startsWith('@')) return 'kw'
        if (token.startsWith('--')) return 'attr'
        return 'num'
      }
      if (lang === 'yaml' || lang === 'ini') {
        if (token.startsWith('#') || token.startsWith(';')) return 'cmt'
        if (token.trimStart().startsWith('[')) return 'kw'
        if (token.startsWith('"') || token.startsWith("'")) return 'str'
        if (/^-?\d/.test(token)) return 'num'
        if (/^(?:true|false|null|yes|no)$/i.test(token)) return 'kw'
        return 'attr'
      }
      if (lang === 'docker') {
        if (token.startsWith('#')) return 'cmt'
        if (token.startsWith('"') || token.startsWith("'")) return 'str'
        if (token.startsWith('$')) return 'attr'
        return 'kw'
      }
      if (token.startsWith('//') || token.startsWith('/*') || token.startsWith('#') || token.startsWith('--')) return 'cmt'
      if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) return 'str'
      if (token.startsWith('$')) return 'attr'
      if (/^\d/.test(token)) return 'num'
      return 'kw'
    }

    function tokenizeCode(path, text) {
      const lang = langForPath(path)
      if (!lang || !text || text.length > HIGHLIGHT_MAX_CHARS) return null
      const rule = TOKEN_RULES[lang]
      if (!rule) return null
      const regex = new RegExp(rule.source, rule.flags)
      const nodes = []
      let lastIndex = 0
      let key = 0
      let match
      while ((match = regex.exec(text)) !== null) {
        if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index))
        const token = match[0]
        if (token.length === 0) {
          regex.lastIndex += 1
          continue
        }
        let kind = classifyToken(lang, token)
        if (lang === 'json' && token.startsWith('"') && text[match.index + token.length] !== undefined) {
          const rest = text.slice(match.index + token.length)
          if (/^\s*:/.test(rest)) kind = 'attr'
        }
        nodes.push(h('span', { key: key++, className: 'dsh-ide-kit-tok-' + kind }, token))
        lastIndex = match.index + token.length
      }
      if (lastIndex < text.length) nodes.push(text.slice(lastIndex))
      if (text.endsWith('\n')) nodes.push('\n')
      return nodes
    }

    function formatLineRef(path, text, selectionStart, selectionEnd) {
      const raw = String(text || '')
      const start = Math.max(0, Math.min(Number(selectionStart) || 0, raw.length))
      const end = Math.max(start, Math.min(Number(selectionEnd) || start, raw.length))
      if (start === 0 && end === 0) return path
      const startLine = raw.slice(0, start).split('\n').length
      const effectiveEnd = end > start && raw[end - 1] === '\n' ? end - 1 : end
      const endLine = raw.slice(0, effectiveEnd).split('\n').length
      if (end > start && endLine > startLine) return path + ':' + startLine + '-' + endLine
      return path + ':' + startLine
    }

    // ── go-to-definition helpers ─────────────────────────────────────────────

    const RESOLVE_EXTS = ['', '.js', '.ts', '.tsx', '.jsx', '.mjs', '.cjs', '.json', '.py', '.go', '.css', '.scss', '.vue']
    const INDEX_FILES = ['/index.js', '/index.ts', '/index.tsx', '/index.jsx', '/index.mjs']

    function normalizeRelPath(baseDir, specifier) {
      const raw = String(specifier || '').trim()
      if (!raw) return null
      let joined
      if (raw.startsWith('./') || raw.startsWith('../')) {
        joined = (baseDir ? baseDir + '/' : '') + raw
      } else if (raw.startsWith('@/')) {
        joined = 'src/' + raw.slice(2)
      } else if (raw.startsWith('/')) {
        joined = raw.slice(1)
      } else {
        return null
      }
      const parts = []
      for (const seg of joined.split('/')) {
        if (!seg || seg === '.') continue
        if (seg === '..') {
          if (parts.length === 0) return null
          parts.pop()
        } else {
          parts.push(seg)
        }
      }
      return parts.join('/')
    }

    function resolveGoPackageFiles(specifier, files) {
      const list = Array.isArray(files) ? files : []
      const pkg = String(specifier || '').replace(/^go:/, '')
      const parts = pkg.split('/').filter(Boolean)
      for (let i = 0; i < parts.length; i += 1) {
        const dir = parts.slice(i).join('/') + '/'
        const hits = list.filter(function (p) {
          if (!p.endsWith('.go') || p.endsWith('_test.go')) return false
          const idx = p.startsWith(dir) ? 0 : p.indexOf('/' + dir)
          if (idx === -1) return false
          const rest = p.slice(idx + (idx === 0 ? dir.length : dir.length + 1))
          return !rest.includes('/')
        })
        if (hits.length > 0) return hits
      }
      return []
    }

    function parseJavaWildcards(text) {
      const raw = String(text || '')
      const pkgs = []
      const re = /^\s*import\s+(?:static\s+)?([A-Za-z_][A-Za-z0-9_.]*)\.\*\s*;?/gm
      let m
      while ((m = re.exec(raw)) !== null) {
        pkgs.push(m[1].replace(/\./g, '/'))
      }
      return pkgs
    }

    function inferVarType(text, varName) {
      const raw = String(text || '')
      const name = String(varName || '')
      if (!name || /^[A-Z]/.test(name)) return null
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      // Java / Kotlin / C# field, parameter, or local variable: `private UserService userService;` / `List<User> users`
      const javaRe = new RegExp('(?:^|[\\s(,;{])([A-Z][A-Za-z0-9_]*)(?:<[^\\n>]*>)?(?:\\[\\])?\\s+' + escaped + '\\b', 'm')
      const javaHit = raw.match(javaRe)
      if (javaHit) return javaHit[1]
      // Go / Kotlin / TS typed declaration: `svc *UserService`, `val svc: UserService`, `svc: UserService`
      const typedRe = new RegExp('\\b' + escaped + '\\s*(?::\\s*|\\s+)\\*?(?:[A-Za-z_][A-Za-z0-9_]*\\.)?([A-Z][A-Za-z0-9_]*)\\b')
      const typedHit = raw.match(typedRe)
      if (typedHit) return typedHit[1]
      return null
    }

    function resolveTypeFile(fromPath, typeName, text, files, imports) {
      const list = Array.isArray(files) ? files : []
      if (!typeName || list.length === 0) return null
      if (imports && imports[typeName]) {
        const imported = resolveImportPath(fromPath, imports[typeName].specifier, list)
        if (imported) return imported
      }
      const lowerFrom = String(fromPath || '').toLowerCase()
      const isJavaLike = lowerFrom.endsWith('.java') || lowerFrom.endsWith('.kt')
      if (!isJavaLike) return null
      const slash = String(fromPath || '').lastIndexOf('/')
      const baseDir = slash === -1 ? '' : String(fromPath).slice(0, slash)
      const exts = lowerFrom.endsWith('.kt') ? ['.kt', '.java'] : ['.java', '.kt']
      // 1. Same package directory
      for (const ext of exts) {
        const samePkg = (baseDir ? baseDir + '/' : '') + typeName + ext
        if (list.includes(samePkg)) return samePkg
      }
      // 2. Wildcard imports (`import com.example.service.*;`)
      const wildcards = parseJavaWildcards(text)
      for (const pkg of wildcards) {
        for (const ext of exts) {
          const suffix = pkg + '/' + typeName + ext
          const hit = list.find(function (p) { return p === suffix || p.endsWith('/' + suffix) })
          if (hit) return hit
        }
      }
      // 3. Unique/first workspace class file matching `<TypeName>.java` / `.kt`
      for (const ext of exts) {
        const hit = list.find(function (p) { return p === typeName + ext || p.endsWith('/' + typeName + ext) })
        if (hit) return hit
      }
      return null
    }

    function extractJavaParents(text) {
      const raw = String(text || '')
      const parents = []
      const seen = new Set()
      const re = /\b(?:class|interface|enum|record)\s+[A-Za-z_][A-Za-z0-9_]*(?:<[^>\n]*>)?(?:\s+extends\s+([A-Za-z0-9_.,<>\s]+?))?(?:\s+implements\s+([A-Za-z0-9_.,<>\s]+?))?\s*\{/g
      let m
      while ((m = re.exec(raw)) !== null) {
        const clauses = [m[1], m[2]].filter(Boolean)
        for (const clause of clauses) {
          const stripped = clause.replace(/<[^>]*>/g, '')
          for (const part of stripped.split(',')) {
            const name = part.trim().split('.').pop()
            if (name && /^[A-Z][A-Za-z0-9_]*$/.test(name) && !seen.has(name)) {
              seen.add(name)
              parents.push(name)
            }
          }
        }
      }
      return parents
    }

    function findMyBatisCounterpart(fromPath, text, files) {
      const list = Array.isArray(files) ? files : []
      if (list.length === 0) return null
      const lower = String(fromPath || '').toLowerCase()
      const base = basename(fromPath)
      if (lower.endsWith('.java') || lower.endsWith('.kt')) {
        const stem = base.replace(/\.(?:java|kt)$/i, '')
        if (!/(?:Mapper|Dao|Repository)$/.test(stem)) return null
        const targetName = stem + '.xml'
        return list.find(function (p) { return p === targetName || p.endsWith('/' + targetName) }) || null
      }
      if (lower.endsWith('.xml')) {
        const nsMatch = String(text || '').match(/<mapper\b[^>]*\bnamespace=["']([A-Za-z0-9_.]+)["']/)
        if (nsMatch) {
          const suffix = nsMatch[1].replace(/\./g, '/')
          for (const ext of ['.java', '.kt']) {
            const hit = list.find(function (p) { return p === suffix + ext || p.endsWith('/' + suffix + ext) })
            if (hit) return hit
          }
        }
        const stem = base.replace(/\.xml$/i, '')
        for (const ext of ['.java', '.kt']) {
          const hit = list.find(function (p) { return p === stem + ext || p.endsWith('/' + stem + ext) })
          if (hit) return hit
        }
      }
      return null
    }

    function inferModuleRoot(fromPath) {
      const p = String(fromPath || '').replace(/\\/g, '/')
      const srcIdx = p.indexOf('/src/')
      if (srcIdx > 0) return p.slice(0, srcIdx)
      const parts = p.split('/').filter(Boolean)
      if (parts.length >= 3) return parts[0]
      return ''
    }

    function isTestFilePath(path) {
      return /(?:^|\/)(?:test|tests|__tests__)\/|(?:Test|Tests|Spec)\.[A-Za-z]+$|_test\.go$|\.(?:test|spec)\.[A-Za-z]+$/.test(String(path || ''))
    }

    function rankDefMatches(matches, currentPath, qualifier) {
      const list = Array.isArray(matches) ? matches : []
      const cur = String(currentPath || '')
      const curSlash = cur.lastIndexOf('/')
      const curDir = curSlash === -1 ? '' : cur.slice(0, curSlash)
      const curMod = inferModuleRoot(cur)
      const qLower = String(qualifier || '').toLowerCase()
      const seen = new Set()
      const deduped = []
      for (const item of list) {
        if (!item || typeof item.path !== 'string') continue
        const key = item.path + ':' + item.line
        if (seen.has(key)) continue
        seen.add(key)
        let score = 0
        const slash = item.path.lastIndexOf('/')
        const dir = slash === -1 ? '' : item.path.slice(0, slash)
        if (curDir && dir === curDir) score += 30
        if (curMod && (item.path === curMod || item.path.startsWith(curMod + '/'))) score += 15
        score += isTestFilePath(item.path) ? -15 : 20
        if (qLower && basename(item.path).toLowerCase().includes(qLower)) score += 25
        deduped.push({ item: item, score: score })
      }
      deduped.sort(function (a, b) { return b.score - a.score })
      return deduped.map(function (entry) { return entry.item })
    }

    function resolveImportPath(fromPath, specifier, files) {
      const list = Array.isArray(files) ? files : []
      if (list.length === 0) return null
      const rawSpec = String(specifier || '')
      if (rawSpec.startsWith('java:')) {
        const suffix = rawSpec.slice('java:'.length)
        for (const ext of ['.java', '.kt']) {
          const hit = list.find(function (p) { return p === suffix + ext || p.endsWith('/' + suffix + ext) })
          if (hit) return hit
        }
        return null
      }
      if (rawSpec.startsWith('py:')) {
        const suffix = rawSpec.slice('py:'.length)
        for (const tail of [suffix + '.py', suffix + '/__init__.py']) {
          const hit = list.find(function (p) { return p === tail || p.endsWith('/' + tail) })
          if (hit) return hit
        }
        return null
      }
      if (rawSpec.startsWith('go:')) {
        const goFiles = resolveGoPackageFiles(rawSpec, list)
        return goFiles.length > 0 ? goFiles[0] : null
      }
      const fileSet = new Set(list)
      const slash = String(fromPath || '').lastIndexOf('/')
      const baseDir = slash === -1 ? '' : String(fromPath).slice(0, slash)
      const normalized = normalizeRelPath(baseDir, rawSpec)
      if (!normalized) return null
      for (const ext of RESOLVE_EXTS) {
        if (fileSet.has(normalized + ext)) return normalized + ext
      }
      for (const idx of INDEX_FILES) {
        if (fileSet.has(normalized + idx)) return normalized + idx
      }
      // Handle TS/ESM `.js` specifier pointing to `.ts`/`.tsx` source file.
      if (normalized.endsWith('.js')) {
        const stem = normalized.slice(0, -3)
        for (const alt of ['.ts', '.tsx', '.jsx']) {
          if (fileSet.has(stem + alt)) return stem + alt
        }
      }
      return null
    }

    function parseImports(text) {
      const raw = String(text || '')
      /** @type {Record<string, { specifier: string, original: string | null, namespace?: boolean }>} */
      const map = Object.create(null)

      // ES imports: import Default, { a, b as c } from '...' / import * as ns from '...'
      const esRe = /import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g
      let match
      while ((match = esRe.exec(raw)) !== null) {
        const clause = match[1].trim()
        const specifier = match[2]
        const nsMatch = clause.match(/\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)/)
        if (nsMatch) {
          map[nsMatch[1]] = { specifier: specifier, original: null, namespace: true }
        }
        const namedMatch = clause.match(/\{([\s\S]*?)\}/)
        if (namedMatch) {
          for (const entry of namedMatch[1].split(',')) {
            const cleaned = entry.replace(/\btype\s+/, '').trim()
            if (!cleaned) continue
            const parts = cleaned.split(/\s+as\s+/)
            const original = parts[0].trim()
            const local = (parts[1] || parts[0]).trim()
            if (local) map[local] = { specifier: specifier, original: original }
          }
        }
        const withoutNamed = clause.replace(/\{[\s\S]*?\}/, '').replace(/\*\s+as\s+[A-Za-z_$][A-Za-z0-9_$]*/, '').replace(/,/g, '').trim()
        if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(withoutNamed)) {
          map[withoutNamed] = { specifier: specifier, original: withoutNamed }
        }
      }

      // CommonJS: const { a, b: c } = require('...') / const foo = require('...')
      const cjsRe = /(?:const|let|var)\s+(\{[\s\S]*?\}|[A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g
      while ((match = cjsRe.exec(raw)) !== null) {
        const lhs = match[1].trim()
        const specifier = match[2]
        if (lhs.startsWith('{')) {
          for (const entry of lhs.slice(1, -1).split(',')) {
            const cleaned = entry.trim()
            if (!cleaned) continue
            const parts = cleaned.split(':')
            const original = parts[0].trim()
            const local = (parts[1] || parts[0]).trim()
            if (local) map[local] = { specifier: specifier, original: original }
          }
        } else {
          map[lhs] = { specifier: specifier, original: lhs }
        }
      }

      // Python: relative `from .foo import bar` and absolute `from pkg.mod import bar as baz`
      const pyRe = /from\s+(\.{1,3}[A-Za-z0-9_.]*|[A-Za-z_][A-Za-z0-9_.]*)\s+import\s+([^\n#]+)/g
      while ((match = pyRe.exec(raw)) !== null) {
        const mod = match[1]
        let specifier
        if (mod.startsWith('.')) {
          const dots = mod.match(/^\.+/)[0]
          const rest = mod.slice(dots.length).replace(/\./g, '/')
          const prefix = dots.length === 1 ? './' : '../'.repeat(dots.length - 1)
          specifier = prefix + rest
        } else {
          specifier = 'py:' + mod.replace(/\./g, '/')
        }
        for (const entry of match[2].split(',')) {
          const cleaned = entry.replace(/[()]/g, '').trim()
          if (!cleaned) continue
          const parts = cleaned.split(/\s+as\s+/)
          const original = parts[0].trim()
          const local = (parts[1] || parts[0]).trim()
          if (local) map[local] = { specifier: specifier, original: original }
        }
      }

      // Java / Kotlin: `import com.example.service.UserService;`
      const javaRe = /^\s*import\s+(?:static\s+)?([A-Za-z_][A-Za-z0-9_.]*)\.([A-Za-z_][A-Za-z0-9_]*)\s*;?/gm
      while ((match = javaRe.exec(raw)) !== null) {
        const pkgPath = match[1].replace(/\./g, '/')
        const symbol = match[2]
        map[symbol] = { specifier: 'java:' + pkgPath + '/' + symbol, original: symbol }
      }

      // Go: single `import "pkg/path"` or grouped `import ( alias "pkg/path" )`
      const goSingleRe = /^\s*import\s+(?:([A-Za-z_][A-Za-z0-9_]*)\s+)?"([^"]+)"/gm
      while ((match = goSingleRe.exec(raw)) !== null) {
        const pkg = match[2]
        const alias = match[1] || pkg.split('/').pop()
        if (alias) map[alias] = { specifier: 'go:' + pkg, original: null, namespace: true }
      }
      const goBlockRe = /import\s*\(([\s\S]*?)\)/g
      while ((match = goBlockRe.exec(raw)) !== null) {
        const entryRe = /^\s*(?:([A-Za-z_][A-Za-z0-9_]*)\s+)?"([^"]+)"/gm
        let em
        while ((em = entryRe.exec(match[1])) !== null) {
          const pkg = em[2]
          const alias = em[1] || pkg.split('/').pop()
          if (alias) map[alias] = { specifier: 'go:' + pkg, original: null, namespace: true }
        }
      }

      return map
    }

    function symbolAtOffset(text, offset) {
      const raw = String(text || '')
      const pos = Math.max(0, Math.min(Number(offset) || 0, raw.length))
      const lineStart = raw.lastIndexOf('\n', Math.max(0, pos - 1)) + 1
      const lineEndIdx = raw.indexOf('\n', pos)
      const lineEnd = lineEndIdx === -1 ? raw.length : lineEndIdx
      const line = raw.slice(lineStart, lineEnd)
      const col = pos - lineStart

      // 1. Check if cursor is inside a quoted import/require path on this line.
      const pathRe = /(?:from\s+|import\s+|require\(\s*)(['"])([^'"]+)\1/g
      let m
      while ((m = pathRe.exec(line)) !== null) {
        const specStart = m.index + m[0].indexOf(m[1]) + 1
        const specEnd = specStart + m[2].length
        if (col >= specStart - 1 && col <= specEnd + 1) {
          return { kind: 'specifier', specifier: m[2] }
        }
      }

      // 2. Extract identifier under cursor (plus optional `qualifier.` before it).
      const isIdent = function (ch) { return /[A-Za-z0-9_$]/.test(ch || '') }
      let start = pos
      let end = pos
      if (start > 0 && !isIdent(raw[start]) && isIdent(raw[start - 1])) start -= 1
      while (start > 0 && isIdent(raw[start - 1])) start -= 1
      while (end < raw.length && isIdent(raw[end])) end += 1
      const name = raw.slice(start, end)
      if (!name || /^\d/.test(name)) return null

      let qualifier = null
      if (start > 1 && raw[start - 1] === '.') {
        let qStart = start - 1
        while (qStart > 0 && isIdent(raw[qStart - 1])) qStart -= 1
        const q = raw.slice(qStart, start - 1)
        if (q && !/^\d/.test(q)) qualifier = q
      }
      const lineNumber = raw.slice(0, start).split('\n').length
      return { kind: 'symbol', name: name, qualifier: qualifier, line: lineNumber }
    }

    function findDefinitionLine(text, symbol, excludeLine) {
      const escaped = String(symbol || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (!escaped) return null
      const patterns = [
        new RegExp('^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s+' + escaped + '\\b'),
        new RegExp('^\\s*(?:export\\s+)?(?:default\\s+)?(?:public\\s+|private\\s+|protected\\s+|abstract\\s+|final\\s+|sealed\\s+|data\\s+)?(?:class|interface|enum|record|struct|trait)\\s+' + escaped + '\\b'),
        new RegExp('^\\s*(?:export\\s+)?(?:const|let|var|type)\\s+' + escaped + '\\b'),
        new RegExp('^\\s*(?:pub\\s+)?(?:async\\s+)?fn\\s+' + escaped + '\\b'),
        new RegExp('^\\s*func\\s+(?:\\([^)]*\\)\\s*)?' + escaped + '\\b'),
        new RegExp('^\\s*(?:async\\s+)?def\\s+' + escaped + '\\b'),
        // Java / C# / Kotlin / C++ method declarations (one or more modifiers + return type + name + '(')
        new RegExp('^\\s*(?:(?:public|private|protected|static|final|abstract|synchronized|override|virtual|async|default)\\s+)+(?:[A-Za-z0-9_<>,.?\\[\\]\\s]+?\\s+)?' + escaped + '\\s*\\('),
        // Java / Kotlin interface or package-private method without visibility modifier (e.g. `List<User> getUserById(Long id);`)
        new RegExp('^\\s*(?:@[A-Za-z0-9_]+(?:\\([^)]*\\))?\\s+)?(?:[A-Z][A-Za-z0-9_<>,.?\\[\\]\\s]*|void|boolean|byte|short|int|long|float|double|char)\\s+' + escaped + '\\s*\\('),
        new RegExp('^\\s*(?:async\\s+)?' + escaped + '\\s*\\([^)]*\\)\\s*\\{'),
        new RegExp('^\\s*' + escaped + '\\s*:\\s*(?:async\\s+)?(?:function|\\()'),
        // SQL table / view / function / procedure
        new RegExp('^\\s*CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:TEMPORARY\\s+)?(?:TABLE|VIEW|MATERIALIZED\\s+VIEW|FUNCTION|PROCEDURE|TRIGGER)\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?[`"\\[]?(?:[A-Za-z0-9_]+\\.)?[`"\\[]?' + escaped + '\\b', 'i'),
        // MyBatis XML statement / resultMap id
        new RegExp('<(?:select|insert|update|delete|sql|resultMap)\\b[^>]*\\bid=["\']' + escaped + '["\']'),
      ]
      const lines = String(text || '').split(/\r?\n/)
      for (let index = 0; index < lines.length; index += 1) {
        const lineNum = index + 1
        if (excludeLine && lineNum === excludeLine) continue
        const line = lines[index]
        for (const pattern of patterns) {
          if (pattern.test(line)) return lineNum
        }
      }
      return null
    }

    async function copyText(text) {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(text)
          return true
        } catch {
          return false
        }
      }
      return false
    }

    // ── safe zero-dependency Markdown preview ────────────────────────────────

    function isSafeHref(url) {
      const trimmed = String(url || '').trim()
      if (!trimmed) return false
      if (trimmed.startsWith('#') || trimmed.startsWith('./') || trimmed.startsWith('../') || trimmed.startsWith('/')) return true
      return /^(?:https?:|mailto:)/i.test(trimmed)
    }

    function renderMdInline(text) {
      const raw = String(text || '')
      const nodes = []
      const re = /`([^`\n]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\*([^*\n]+)\*/g
      let last = 0
      let key = 0
      let m
      while ((m = re.exec(raw)) !== null) {
        if (m.index > last) nodes.push(raw.slice(last, m.index))
        if (m[1] !== undefined) {
          nodes.push(h('code', { key: key++, className: 'dsh-ide-kit-md-code' }, m[1]))
        } else if (m[2] !== undefined && m[3] !== undefined) {
          if (isSafeHref(m[3])) {
            nodes.push(h('a', {
              key: key++,
              className: 'dsh-ide-kit-md-link',
              href: m[3],
              target: '_blank',
              rel: 'noopener noreferrer',
            }, m[2]))
          } else {
            nodes.push(m[2])
          }
        } else if (m[4] !== undefined) {
          nodes.push(h('strong', { key: key++ }, m[4]))
        } else if (m[5] !== undefined) {
          nodes.push(h('del', { key: key++ }, m[5]))
        } else if (m[6] !== undefined) {
          nodes.push(h('em', { key: key++ }, m[6]))
        }
        last = m.index + m[0].length
      }
      if (last < raw.length) nodes.push(raw.slice(last))
      return nodes
    }

    function parseTableRow(line) {
      const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
      return trimmed.split('|').map(function (cell) { return cell.trim() })
    }

    function renderMarkdown(text) {
      const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
      const blocks = []
      let i = 0
      let key = 0

      while (i < lines.length) {
        const line = lines[i]
        if (line.trim() === '') {
          i += 1
          continue
        }

        // Fenced code block
        const fence = line.match(/^```([A-Za-z0-9_.-]*)\s*$/)
        if (fence) {
          const langHint = fence[1] ? 'code.' + fence[1] : ''
          const codeLines = []
          i += 1
          while (i < lines.length && !/^```\s*$/.test(lines[i])) {
            codeLines.push(lines[i])
            i += 1
          }
          if (i < lines.length) i += 1
          const codeText = codeLines.join('\n')
          const tokens = langHint ? tokenizeCode(langHint, codeText) : null
          blocks.push(h('pre', { key: key++, className: 'dsh-ide-kit-md-pre' },
            h('code', null, tokens || codeText),
          ))
          continue
        }

        // Heading
        const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*$/)
        if (heading) {
          const level = heading[1].length
          blocks.push(h('h' + level, { key: key++, className: 'dsh-ide-kit-md-h dsh-ide-kit-md-h' + level }, renderMdInline(heading[2])))
          i += 1
          continue
        }

        // Horizontal rule
        if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
          blocks.push(h('hr', { key: key++, className: 'dsh-ide-kit-md-hr' }))
          i += 1
          continue
        }

        // Blockquote
        if (/^\s*>\s?/.test(line)) {
          const quoteLines = []
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
            quoteLines.push(lines[i].replace(/^\s*>\s?/, ''))
            i += 1
          }
          blocks.push(h('blockquote', { key: key++, className: 'dsh-ide-kit-md-quote' }, renderMdInline(quoteLines.join(' '))))
          continue
        }

        // GFM Table
        if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)+\s*\|?\s*$/.test(lines[i + 1])) {
          const headerCells = parseTableRow(line)
          i += 2
          const bodyRows = []
          while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
            bodyRows.push(parseTableRow(lines[i]))
            i += 1
          }
          blocks.push(h('div', { key: key++, className: 'dsh-ide-kit-md-table-wrap' },
            h('table', { className: 'dsh-ide-kit-md-table' },
              h('thead', null, h('tr', null, headerCells.map(function (cell, ci) {
                return h('th', { key: ci }, renderMdInline(cell))
              }))),
              h('tbody', null, bodyRows.map(function (row, ri) {
                return h('tr', { key: ri }, headerCells.map(function (_col, ci) {
                  return h('td', { key: ci }, renderMdInline(row[ci] || ''))
                }))
              })),
            ),
          ))
          continue
        }

        // Unordered list
        if (/^\s*[-*+]\s+/.test(line)) {
          const items = []
          while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
            let itemText = lines[i].replace(/^\s*[-*+]\s+/, '')
            const task = itemText.match(/^\[( |x|X)\]\s+(.*)$/)
            if (task) {
              const checked = task[1].toLowerCase() === 'x'
              items.push(h('li', { key: items.length, className: 'dsh-ide-kit-md-task' },
                h('span', { className: 'dsh-ide-kit-md-check' + (checked ? ' dsh-ide-kit-md-check-on' : '') }, checked ? '☑' : '☐'),
                ' ',
                renderMdInline(task[2]),
              ))
            } else {
              items.push(h('li', { key: items.length }, renderMdInline(itemText)))
            }
            i += 1
          }
          blocks.push(h('ul', { key: key++, className: 'dsh-ide-kit-md-list' }, items))
          continue
        }

        // Ordered list
        if (/^\s*\d+\.\s+/.test(line)) {
          const items = []
          while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
            items.push(h('li', { key: items.length }, renderMdInline(lines[i].replace(/^\s*\d+\.\s+/, ''))))
            i += 1
          }
          blocks.push(h('ol', { key: key++, className: 'dsh-ide-kit-md-list' }, items))
          continue
        }

        // Paragraph
        const para = []
        while (
          i < lines.length
          && lines[i].trim() !== ''
          && !/^```/.test(lines[i])
          && !/^#{1,6}\s+/.test(lines[i])
          && !/^\s*>\s?/.test(lines[i])
          && !/^\s*[-*+]\s+/.test(lines[i])
          && !/^\s*\d+\.\s+/.test(lines[i])
        ) {
          para.push(lines[i])
          i += 1
        }
        blocks.push(h('p', { key: key++, className: 'dsh-ide-kit-md-p' }, renderMdInline(para.join(' '))))
      }

      return blocks.length > 0 ? blocks : [h('div', { key: 0, className: 'dsh-ide-kit-empty' }, '空文档')]
    }

    // ── editor ───────────────────────────────────────────────────────────────

    function EditorView(props) {
      const tab = props.tab
      const gutterRef = useRef(null)
      const highlightRef = useRef(null)
      const codeRef = useRef(null)
      const findInputRef = useRef(null)
      const [wrap, setWrap] = useState(false)
      const [preview, setPreview] = useState(false)
      const [findOpen, setFindOpen] = useState(false)
      const isMarkdown = tab && langForPath(tab.path) === 'md'
      const showPreview = Boolean(isMarkdown && preview)
      const [findQuery, setFindQuery] = useState('')
      const [findIndex, setFindIndex] = useState(0)
      const lineCount = tab && typeof tab.text === 'string' ? tab.text.split('\n').length : 1
      const numbers = []
      for (let index = 1; index <= lineCount; index += 1) numbers.push(index)

      const highlighted = useMemo(function () {
        if (!tab || tab.loading || typeof tab.text !== 'string') return null
        return tokenizeCode(tab.path, tab.text)
      }, [tab ? tab.path : null, tab ? tab.text : '', tab ? tab.loading : true])

      const findMatches = useMemo(function () {
        if (!findOpen || !findQuery || !tab || typeof tab.text !== 'string') return []
        const needle = findQuery.toLowerCase()
        const haystack = tab.text.toLowerCase()
        const offsets = []
        let pos = 0
        while (pos <= haystack.length && offsets.length < 500) {
          const hit = haystack.indexOf(needle, pos)
          if (hit === -1) break
          offsets.push(hit)
          pos = hit + Math.max(1, needle.length)
        }
        return offsets
      }, [findOpen, findQuery, tab ? tab.text : ''])

      useEffect(function () {
        const jump = props.jumpTarget
        if (!jump || !tab || tab.loading || jump.path !== tab.path) return
        const targetLine = Math.max(1, Number(jump.line) || 1)
        const lines = String(tab.text || '').split('\n')
        let start = 0
        for (let index = 0; index < Math.min(targetLine - 1, lines.length); index += 1) {
          start += lines[index].length + 1
        }
        const lineText = lines[targetLine - 1] || ''
        const end = start + lineText.length
        const el = codeRef.current
        if (!el) return
        if (typeof el.focus === 'function') el.focus()
        if (typeof el.setSelectionRange === 'function') el.setSelectionRange(start, end)
        const approxLineHeight = 18.6
        const targetScroll = Math.max(0, (targetLine - 5) * approxLineHeight)
        el.scrollTop = targetScroll
        if (gutterRef.current) gutterRef.current.scrollTop = targetScroll
        if (highlightRef.current) {
          highlightRef.current.scrollTop = targetScroll
          highlightRef.current.scrollLeft = el.scrollLeft || 0
        }
      }, [props.jumpTarget, tab ? tab.path : null, tab ? tab.loading : true])

      function selectMatchAt(index) {
        if (findMatches.length === 0) return
        const normalized = ((index % findMatches.length) + findMatches.length) % findMatches.length
        setFindIndex(normalized)
        const offset = findMatches[normalized]
        const el = codeRef.current
        if (!el) return
        if (typeof el.setSelectionRange === 'function') el.setSelectionRange(offset, offset + findQuery.length)
        const before = String(tab.text || '').slice(0, offset)
        const lineNumber = before.split('\n').length
        const targetScroll = Math.max(0, (lineNumber - 5) * 18.6)
        el.scrollTop = targetScroll
        if (gutterRef.current) gutterRef.current.scrollTop = targetScroll
        if (highlightRef.current) {
          highlightRef.current.scrollTop = targetScroll
          highlightRef.current.scrollLeft = el.scrollLeft || 0
        }
      }

      if (!tab) return h('div', { className: 'dsh-ide-kit-empty' }, '没有打开的文件')
      if (tab.loading) return h('div', { className: 'dsh-ide-kit-empty' }, '正在读取 ' + tab.path + '…')

      function handleScroll(event) {
        if (gutterRef.current) gutterRef.current.scrollTop = event.target.scrollTop
        if (highlightRef.current) {
          highlightRef.current.scrollTop = event.target.scrollTop
          highlightRef.current.scrollLeft = event.target.scrollLeft
        }
      }

      function handleCopyRef() {
        const el = codeRef.current
        const start = el && typeof el.selectionStart === 'number' ? el.selectionStart : 0
        const end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : start
        const ref = formatLineRef(tab.path, tab.text, start, end)
        void copyText(ref).then(function () {
          if (typeof props.onCopyRef === 'function') props.onCopyRef(ref)
        })
      }

      function handleGoToDefinition(explicitOffset) {
        if (typeof props.onGoToDefinition !== 'function') return
        const el = codeRef.current
        const offset = typeof explicitOffset === 'number'
          ? explicitOffset
          : (el && typeof el.selectionStart === 'number' ? el.selectionStart : 0)
        props.onGoToDefinition(tab, offset)
      }

      const readOnlyFile = props.canWriteFiles === false

      function handleKeyDown(event) {
        if (event.key === 'F12') {
          event.preventDefault()
          handleGoToDefinition()
          return
        }
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
          event.preventDefault()
          if (!readOnlyFile) props.onSave(tab)
          return
        }
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
          event.preventDefault()
          setFindOpen(true)
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(function () {
              if (findInputRef.current && typeof findInputRef.current.focus === 'function') findInputRef.current.focus()
            })
          }
          return
        }
        if (event.key === 'Tab') {
          event.preventDefault()
          const target = event.target
          // Use execCommand('insertText') when available so the browser keeps its native undo stack.
          let inserted = false
          if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
            try {
              inserted = document.execCommand('insertText', false, '  ') === true
            } catch {
              inserted = false
            }
          }
          if (!inserted) {
            const start = target.selectionStart
            const end = target.selectionEnd
            const next = target.value.slice(0, start) + '  ' + target.value.slice(end)
            props.onChange(tab.path, next)
            if (typeof requestAnimationFrame === 'function') {
              requestAnimationFrame(function () {
                target.selectionStart = target.selectionEnd = start + 2
              })
            }
          }
        }
      }

      return h('div', { className: 'dsh-ide-kit-editor' },
        h('div', { className: 'dsh-ide-kit-editor-bar' },
          h('span', { className: 'dsh-ide-kit-editor-path', title: tab.path }, tab.path),
          h('span', { className: 'dsh-ide-kit-editor-state' + (tab.text !== tab.original ? ' dsh-ide-kit-editor-dirty' : '') },
            tab.text !== tab.original ? '已修改' : '已保存'),
          isMarkdown ? h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn' + (showPreview ? ' dsh-ide-kit-btn-primary' : ''),
            onClick: function () { setPreview(function (value) { return !value }) },
            title: showPreview ? '切回 Markdown 源码编辑' : '预览 Markdown 渲染效果',
          }, showPreview ? '编辑源码' : '预览') : null,
          h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn',
            onClick: function () { handleGoToDefinition() },
            title: '跳转到光标处引入的方法或文件（F12 或 Cmd/Ctrl+点击）',
          }, '跳转定义'),
          h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn',
            onClick: handleCopyRef,
            title: '复制 路径:行号（选中代码时复制行范围，方便贴给 Agent）',
          }, '复制引用'),
          props.canViewDiff && typeof props.onViewDiff === 'function' ? h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn',
            onClick: function () { props.onViewDiff(tab.path) },
            title: '查看此文件的 Git 差异',
          }, '查看 Diff') : null,
          h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn' + (wrap ? ' dsh-ide-kit-btn-primary' : ''),
            onClick: function () { setWrap(function (value) { return !value }) },
            title: wrap ? '切换为不换行' : '切换为自动换行',
          }, wrap ? '不换行' : '换行'),
          typeof props.onRename === 'function' ? h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn',
            disabled: readOnlyFile || tab.saving || tab.version === null || tab.text !== tab.original,
            onClick: function () { props.onRename(tab) },
            title: readOnlyFile ? '当前会话只读，无法重命名文件' : (tab.text !== tab.original ? '请先保存修改后再重命名' : '重命名或移动文件'),
          }, '重命名') : null,
          typeof props.onDelete === 'function' ? h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn dsh-ide-kit-btn-danger',
            disabled: readOnlyFile || tab.saving || tab.version === null,
            onClick: function () { props.onDelete(tab) },
            title: readOnlyFile ? '当前会话只读，无法删除文件' : '删除此文件',
          }, '删除') : null,
          h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn',
            disabled: tab.saving,
            onClick: function () { props.onReload(tab) },
            title: '重新从磁盘读取',
          }, '重新加载'),
          h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn dsh-ide-kit-btn-primary',
            disabled: readOnlyFile || tab.saving || tab.text === tab.original,
            onClick: function () { props.onSave(tab) },
            title: readOnlyFile ? '当前会话只读，无法保存文件' : '保存（Ctrl/Cmd+S）',
          }, tab.saving ? '保存中…' : '保存'),
        ),
        tab.staleExternal ? h('div', { className: 'dsh-ide-kit-stale-bar', role: 'status' },
          h('span', null, '磁盘上的文件已被外部（如 Agent）修改，当前编辑器保留你的未保存内容。'),
          props.canViewDiff && typeof props.onViewDiff === 'function' ? h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn',
            onClick: function () { props.onViewDiff(tab.path) },
          }, '查看 Diff') : null,
          h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn dsh-ide-kit-btn-primary',
            onClick: function () { props.onReload(tab) },
          }, '加载磁盘版本'),
        ) : null,
        props.defChoices && props.defChoices.items && props.defChoices.items.length > 0 ? h('div', { className: 'dsh-ide-kit-def-picker', role: 'region', 'aria-label': '定义候选列表' },
          h('div', { className: 'dsh-ide-kit-def-picker-head' },
            h('span', null, '找到 ' + props.defChoices.items.length + ' 处 "' + props.defChoices.symbol + '" 定义，请选择：'),
            h('button', {
              type: 'button',
              className: 'dsh-ide-kit-icon-btn',
              title: '关闭',
              'aria-label': '关闭定义候选',
              onClick: function () { if (typeof props.onCloseDefChoices === 'function') props.onCloseDefChoices() },
            }, '×'),
          ),
          h('div', { className: 'dsh-ide-kit-def-picker-list' },
            props.defChoices.items.map(function (item, idx) {
              return h('button', {
                key: item.path + ':' + item.line + ':' + idx,
                type: 'button',
                className: 'dsh-ide-kit-def-picker-row',
                title: item.path + ':' + item.line,
                onClick: function () {
                  if (typeof props.onPickDefChoice === 'function') props.onPickDefChoice(item)
                },
              },
                h('span', { className: 'dsh-ide-kit-def-picker-path' }, item.path + ':' + item.line),
                h('span', { className: 'dsh-ide-kit-def-picker-code' }, String(item.text || '').trim().slice(0, 120)),
              )
            }),
          ),
        ) : null,
        findOpen ? h('div', { className: 'dsh-ide-kit-find-bar' },
          h('input', {
            ref: findInputRef,
            className: 'dsh-ide-kit-input dsh-ide-kit-find-input',
            value: findQuery,
            placeholder: '在当前文件中查找…',
            'aria-label': '在当前文件中查找',
            onChange: function (event) { setFindQuery(event.target.value); setFindIndex(0) },
            onKeyDown: function (event) {
              if (event.key === 'Enter') {
                event.preventDefault()
                selectMatchAt(event.shiftKey ? findIndex - 1 : findIndex + 1)
              } else if (event.key === 'Escape') {
                setFindOpen(false)
              }
            },
          }),
          h('span', { className: 'dsh-ide-kit-find-count' },
            findQuery === '' ? '' : (findMatches.length === 0 ? '0 / 0' : (Math.min(findIndex + 1, findMatches.length) + ' / ' + findMatches.length))),
          h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn',
            disabled: findMatches.length === 0,
            onClick: function () { selectMatchAt(findIndex - 1) },
            title: '上一个匹配',
          }, '↑'),
          h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn',
            disabled: findMatches.length === 0,
            onClick: function () { selectMatchAt(findIndex + 1) },
            title: '下一个匹配',
          }, '↓'),
          h('button', {
            type: 'button',
            className: 'dsh-ide-kit-btn',
            onClick: function () { setFindOpen(false) },
            title: '关闭查找',
          }, '×'),
        ) : null,
        tab.error ? h('div', { className: 'dsh-ide-kit-error dsh-ide-kit-error-inline', role: 'alert' }, tab.error) : null,
        showPreview
          ? h('div', { className: 'dsh-ide-kit-md-preview' }, renderMarkdown(tab.text))
          : h('div', { className: 'dsh-ide-kit-editor-body' },
          wrap ? null : h('pre', { className: 'dsh-ide-kit-gutter', ref: gutterRef, 'aria-hidden': true }, numbers.join('\n')),
          h('div', { className: 'dsh-ide-kit-code-stage' },
            highlighted && !wrap ? h('pre', {
              ref: highlightRef,
              className: 'dsh-ide-kit-highlight',
              'aria-hidden': true,
            }, highlighted) : null,
            h('textarea', {
              ref: codeRef,
              className: 'dsh-ide-kit-code' + (wrap ? ' dsh-ide-kit-code-wrap' : '') + (highlighted && !wrap ? ' dsh-ide-kit-code-overlay' : ''),
              value: tab.text,
              readOnly: readOnlyFile,
              spellCheck: false,
              wrap: wrap ? 'soft' : 'off',
              'aria-label': '编辑 ' + tab.path,
              onChange: function (event) { props.onChange(tab.path, event.target.value) },
              onScroll: handleScroll,
              onKeyDown: handleKeyDown,
              onClick: function (event) {
                if (event && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault()
                  handleGoToDefinition(event.target && typeof event.target.selectionStart === 'number' ? event.target.selectionStart : undefined)
                }
              },
            }),
          ),
        ),
      )
    }

    // ── main panel ───────────────────────────────────────────────────────────

    const SIDEBAR_MIN_WIDTH = 160
    const SIDEBAR_MAX_WIDTH = 640
    const EDITOR_MIN_WIDTH = 160
    const WORKSPACE_CHROME_WIDTH = 43 // activity bar (38) + splitter (5)

    function IdePanel(props) {
      const compact = props.compact === true
      const liveSessionId = typeof props.useSessions === 'function' ? props.useSessions(currentSessionIdOf) : null
      const [fallbackToLive, setFallbackToLive] = useState(false)
      const sessionId = (fallbackToLive && liveSessionId) ? liveSessionId : (props.sessionId || liveSessionId)
      const [activity, setActivity] = useState('files')
      const [tick, setTick] = useState(0)
      const [status, setStatus] = useState(null)
      const [capabilities, setCapabilities] = useState({ fileWrite: true, gitWrite: true, policyMode: null })
      const [branches, setBranches] = useState([])
      const [commits, setCommits] = useState([])
      const [files, setFiles] = useState([])
      const [filesTruncated, setFilesTruncated] = useState(false)
      const [dirEntries, setDirEntries] = useState({})
      const [expandedDirs, setExpandedDirs] = useState({})
      const [loadingDirs, setLoadingDirs] = useState({})
      const [filesLoading, setFilesLoading] = useState(false)
      const [loading, setLoading] = useState(false)
      const [waitingSession, setWaitingSession] = useState(false)
      const [error, setError] = useState('')
      const [gitError, setGitError] = useState('')
      const [notice, setNotice] = useState('')
      const [gitTab, setGitTab] = useState('changes')
      const [selectedChange, setSelectedChange] = useState(null)
      const [selectedCommit, setSelectedCommit] = useState(null)
      const [centerView, setCenterView] = useState('empty')
      const [tabs, setTabs] = useState([])
      const [activePath, setActivePath] = useState(null)
      const [jumpTarget, setJumpTarget] = useState(null)
      const [defChoices, setDefChoices] = useState(null)
      const [diff, setDiff] = useState({ text: '', loading: false, error: '' })
      const [message, setMessage] = useState('')
      const [newBranch, setNewBranch] = useState('')
      const [mergeBranch, setMergeBranch] = useState('')
      const [mergeResult, setMergeResult] = useState(null)
      const [busy, setBusy] = useState(false)
      const [query, setQuery] = useState('')
      const [searchInclude, setSearchInclude] = useState('')
      const [searchCaseSensitive, setSearchCaseSensitive] = useState(false)
      const [searchRegex, setSearchRegex] = useState(false)
      const [searchResults, setSearchResults] = useState(null)
      const [searching, setSearching] = useState(false)
      const [leftCollapsed, setLeftCollapsed] = useState(compact)
      const [sidebarWidth, setSidebarWidth] = useState(compact ? 220 : 300)
      const workspaceRef = useRef(null)
      const stopResizeRef = useRef(null)
      const retryTimerRef = useRef(null)
      const retryCountRef = useRef(0)
      const noticeTimerRef = useRef(null)
      const stagingRef = useRef(false)
      const lastDiffKeyRef = useRef('')
      const tabsRef = useRef(tabs)
      tabsRef.current = tabs
      const expandedDirsRef = useRef(expandedDirs)
      expandedDirsRef.current = expandedDirs
      const sessionIdRef = useRef(sessionId)
      const previousSessionRef = useRef(sessionId)

      function clearRetryTimer() {
        if (retryTimerRef.current !== null) {
          clearTimeout(retryTimerRef.current)
          retryTimerRef.current = null
        }
      }

      function clearNoticeTimer() {
        if (noticeTimerRef.current !== null) {
          clearTimeout(noticeTimerRef.current)
          noticeTimerRef.current = null
        }
      }

      function showNotice(text) {
        clearNoticeTimer()
        setNotice(text)
        if (text && typeof setTimeout === 'function') {
          noticeTimerRef.current = setTimeout(function () {
            noticeTimerRef.current = null
            setNotice('')
          }, 3000)
        }
      }

      // A different session is a different workspace: drop the previous
      // session's files, tabs, selections and messages, and ignore late
      // responses that arrive after the switch.
      useEffect(function () {
        sessionIdRef.current = sessionId
        if (previousSessionRef.current === sessionId) return
        previousSessionRef.current = sessionId
        clearRetryTimer()
        retryCountRef.current = 0
        setWaitingSession(false)
        setStatus(null)
        setCapabilities({ fileWrite: true, gitWrite: true, policyMode: null })
        setBranches([])
        setCommits([])
        setFiles([])
        setFilesTruncated(false)
        setDirEntries({})
        setExpandedDirs({})
        expandedDirsRef.current = {}
        setLoadingDirs({})
        setLoading(false)
        setFilesLoading(false)
        setError('')
        setGitError('')
        setNotice('')
        setSelectedChange(null)
        setSelectedCommit(null)
        setCenterView('empty')
        setTabs([])
        setActivePath(null)
        setJumpTarget(null)
        setDefChoices(null)
        setDiff({ text: '', loading: false, error: '' })
        setMessage('')
        setNewBranch('')
        setMergeBranch('')
        setMergeResult(null)
        setBusy(false)
        setQuery('')
        setSearchInclude('')
        setSearchResults(null)
        setSearching(false)
      }, [sessionId])

      useEffect(function () {
        return function () {
          clearRetryTimer()
          clearNoticeTimer()
        }
      }, [])

      useEffect(function () {
        if (!sessionId) {
          clearRetryTimer()
          retryCountRef.current = 0
          setWaitingSession(false)
          setStatus(null)
          setBranches([])
          setCommits([])
          setFiles([])
          setFilesTruncated(false)
          setDirEntries({})
          setExpandedDirs({})
          expandedDirsRef.current = {}
          setLoadingDirs({})
          setError('')
          setGitError('')
          setNotice('')
          setTabs([])
          setActivePath(null)
          setJumpTarget(null)
          setSelectedChange(null)
          setSelectedCommit(null)
          setCenterView('empty')
          return undefined
        }
        let cancelled = false
        clearRetryTimer()
        setLoading(true)
        setFilesLoading(true)
        const openDirKeys = Object.keys(expandedDirsRef.current || {}).filter(function (k) { return Boolean(expandedDirsRef.current[k]) })
        Promise.all([
          apiGet('api/dsh-ide/status', { sessionId: sessionId }).then(
            function (payload) { return { ok: true, payload: payload } },
            function (caught) { return { ok: false, error: caught } },
          ),
          apiGet('api/dsh-ide/branches', { sessionId: sessionId }).catch(function () { return null }),
          apiGet('api/dsh-ide/log', { sessionId: sessionId, limit: 50 }).catch(function () { return null }),
          apiGet('api/dsh-ide/files', { sessionId: sessionId }).then(
            function (payload) { return { ok: true, payload: payload } },
            function (caught) { return { ok: false, error: caught } },
          ),
          apiGet('api/dsh-ide/dir', { sessionId: sessionId, path: '' }).catch(function () { return null }),
          Promise.all(openDirKeys.map(function (dirPath) {
            return apiGet('api/dsh-ide/dir', { sessionId: sessionId, path: dirPath })
              .then(function (payload) { return { path: dirPath, payload: payload } })
              .catch(function () { return null })
          })),
        ]).then(function (results) {
          if (cancelled) return
          const statusOutcome = results[0]
          const filesOutcome = results[3]
          const rootDirPayload = results[4]
          const openDirResults = results[5]
          const filesErr = filesOutcome && !filesOutcome.ok && filesOutcome.error ? errorText(filesOutcome.error) : ''
          const statusErr = statusOutcome && !statusOutcome.ok && statusOutcome.error ? errorText(statusOutcome.error) : ''
          const sessionNotActive = filesErr.includes('IDE_CONTEXT_UNAVAILABLE') || statusErr.includes('IDE_CONTEXT_UNAVAILABLE')

          if (sessionNotActive && !filesOutcome.ok) {
            // After a DSH restart, the right-sidebar IDE tab often mounts before
            // the session finishes re-activating (or still holds a pre-restart id).
            if (!fallbackToLive && liveSessionId && liveSessionId !== sessionId) {
              setFallbackToLive(true)
              return
            }
            setStatus(null)
            setFiles([])
            setDirEntries({})
            setGitError('')
            if (retryCountRef.current < 12) {
              const delay = Math.min(4000, 600 + retryCountRef.current * 500)
              retryCountRef.current += 1
              setWaitingSession(true)
              setError('')
              retryTimerRef.current = setTimeout(function () {
                retryTimerRef.current = null
                setTick(function (value) { return value + 1 })
              }, delay)
            } else {
              setWaitingSession(false)
              setError('当前会话尚未激活：请先在左侧点击打开该会话，然后点右上角刷新。')
            }
            return
          }

          retryCountRef.current = 0
          setWaitingSession(false)
          const statusData = statusOutcome && statusOutcome.ok && statusOutcome.payload ? statusOutcome.payload.data : null
          const filesData = filesOutcome && filesOutcome.ok && filesOutcome.payload ? filesOutcome.payload.data : null
          const rootDirData = rootDirPayload && rootDirPayload.data ? rootDirPayload.data : null
          if (statusData) {
            setStatus(statusData)
            setGitError('')
          } else {
            setStatus(null)
            setGitError(statusErr)
          }
          const nextCaps = (statusData && statusData.capabilities)
            || (filesData && filesData.capabilities)
            || (rootDirData && rootDirData.capabilities)
            || null
          if (nextCaps) {
            setCapabilities({
              fileWrite: nextCaps.fileWrite !== false,
              gitWrite: nextCaps.gitWrite !== false,
              policyMode: nextCaps.policyMode || null,
            })
          }
          setBranches(results[1] && results[1].data && Array.isArray(results[1].data.branches) ? results[1].data.branches : [])
          setCommits(results[2] && results[2].data && Array.isArray(results[2].data.commits) ? results[2].data.commits : [])
          if (rootDirData && Array.isArray(rootDirData.entries)) {
            setDirEntries(function (prev) {
              const next = Object.assign({}, prev, { '': rootDirData.entries })
              if (Array.isArray(openDirResults)) {
                for (const item of openDirResults) {
                  if (item && item.payload && item.payload.data && Array.isArray(item.payload.data.entries)) {
                    next[item.path] = item.payload.data.entries
                  }
                }
              }
              return next
            })
          }
          if (filesOutcome && filesOutcome.ok) {
            setFiles(filesData && Array.isArray(filesData.files) ? filesData.files : [])
            setFilesTruncated(Boolean(filesOutcome.payload && filesOutcome.payload.truncated))
            setError('')
          } else if (filesErr) {
            setFiles([])
            setFilesTruncated(false)
            if (!(rootDirData && Array.isArray(rootDirData.entries))) setError(filesErr)
          }
        }).catch(function (caught) {
          if (!cancelled) setError(errorText(caught))
        }).finally(function () {
          if (!cancelled) {
            setLoading(false)
            setFilesLoading(false)
          }
        })
        return function () { cancelled = true }
      }, [sessionId, tick])

      async function loadDir(dirPath) {
        const requestSession = sessionIdRef.current
        if (!requestSession) return
        const key = String(dirPath || '')
        setLoadingDirs(function (prev) { return Object.assign({}, prev, { [key]: true }) })
        try {
          const payload = await apiGet('api/dsh-ide/dir', { sessionId: requestSession, path: key })
          if (sessionIdRef.current !== requestSession) return
          const entries = payload && payload.data && Array.isArray(payload.data.entries) ? payload.data.entries : []
          setDirEntries(function (prev) { return Object.assign({}, prev, { [key]: entries }) })
        } catch {
          // Non-fatal: keep previous state if a directory fails to load.
        } finally {
          if (sessionIdRef.current === requestSession) {
            setLoadingDirs(function (prev) {
              if (!prev[key]) return prev
              const next = Object.assign({}, prev)
              delete next[key]
              return next
            })
          }
        }
      }

      function toggleDir(dirPath, forceOpen) {
        const key = String(dirPath || '')
        const nextOpen = forceOpen === true ? true : !expandedDirs[key]
        setExpandedDirs(function (prev) {
          if (nextOpen) return Object.assign({}, prev, { [key]: true })
          const next = Object.assign({}, prev)
          delete next[key]
          return next
        })
        if (nextOpen && !Array.isArray(dirEntries[key])) {
          void loadDir(key)
        }
      }

      async function syncOpenTabs() {
        const currentSession = sessionIdRef.current
        if (!currentSession) return
        const snapshot = (tabsRef.current || []).filter(function (tab) { return !tab.loading && !tab.saving && tab.version !== null })
        if (snapshot.length === 0) return
        await Promise.all(snapshot.map(async function (tab) {
          try {
            const payload = await apiGet('api/dsh-ide/file', { sessionId: currentSession, path: tab.path })
            if (sessionIdRef.current !== currentSession) return
            if (payload.version === tab.version) return
            setTabs(function (previous) {
              return previous.map(function (item) {
                if (item.path !== tab.path || item.saving) return item
                if (item.version === payload.version) return item
                const dirty = item.text !== item.original
                if (dirty) return Object.assign({}, item, { staleExternal: true })
                return Object.assign({}, item, {
                  text: payload.text,
                  original: payload.text,
                  version: payload.version,
                  staleExternal: false,
                  error: '',
                })
              })
            })
          } catch {
            // Best-effort sync; keep existing tab state on transient errors.
          }
        }))
      }

      useEffect(function () {
        if (!sessionId || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const onFocus = function () {
          setTick(function (value) { return value + 1 })
          void syncOpenTabs()
        }
        window.addEventListener('focus', onFocus)
        return function () { window.removeEventListener('focus', onFocus) }
      }, [sessionId])

      useEffect(function () {
        if (centerView !== 'diff' || !sessionId) return undefined
        let params = null
        let diffKey = ''
        if (selectedCommit) {
          params = { sessionId: sessionId, mode: 'commit', commit: selectedCommit.sha }
          diffKey = 'commit:' + selectedCommit.sha
        } else if (selectedChange) {
          params = { sessionId: sessionId, mode: selectedChange.mode }
          if (selectedChange.mode !== 'commit' && selectedChange.path) params.path = selectedChange.path
          diffKey = selectedChange.mode + ':' + (selectedChange.path || '')
        }
        if (!params) return undefined
        let cancelled = false
        const targetChanged = lastDiffKeyRef.current !== diffKey
        lastDiffKeyRef.current = diffKey
        if (targetChanged) {
          setDiff({ text: '', loading: true, error: '' })
        }
        apiGet('api/dsh-ide/diff', params).then(function (payload) {
          if (!cancelled) setDiff({ text: typeof payload.patch === 'string' ? payload.patch : '', loading: false, error: '' })
        }).catch(function (caught) {
          if (!cancelled) setDiff({ text: '', loading: false, error: errorText(caught) })
        })
        return function () { cancelled = true }
      }, [sessionId, centerView, selectedChange, selectedCommit, tick])

      async function refreshStatusOnly() {
        const requestSession = sessionIdRef.current
        if (!requestSession) return
        try {
          const payload = await apiGet('api/dsh-ide/status', { sessionId: requestSession })
          if (sessionIdRef.current !== requestSession) return
          if (payload && payload.data) {
            setStatus(payload.data)
            setGitError('')
          }
        } catch {
          // Fall back to full refresh on error.
          if (sessionIdRef.current === requestSession) setTick(function (value) { return value + 1 })
        }
      }

      async function perform(route, body, okText) {
        if (busy) return false
        const requestSession = sessionId
        setBusy(true)
        setError('')
        try {
          const payload = await apiPost('api/dsh-ide/' + route, Object.assign({ sessionId: sessionId }, body))
          if (sessionIdRef.current !== requestSession) return null
          showNotice(okText)
          setTick(function (value) { return value + 1 })
          return payload
        } catch (caught) {
          if (sessionIdRef.current === requestSession) setError(errorText(caught))
          return null
        } finally {
          if (sessionIdRef.current === requestSession) setBusy(false)
        }
      }

      async function stagePaths(action, paths) {
        if (!paths || paths.length === 0 || busy || stagingRef.current) return
        const STAGE_BATCH_SIZE = 50
        const requestSession = sessionId
        stagingRef.current = true
        setError('')
        let processed = 0
        try {
          for (let offset = 0; offset < paths.length; offset += STAGE_BATCH_SIZE) {
            const batch = paths.slice(offset, offset + STAGE_BATCH_SIZE)
            await apiPost('api/dsh-ide/stage', { sessionId: sessionId, action: action, paths: batch })
            if (sessionIdRef.current !== requestSession) return
            processed += batch.length
          }
          showNotice(action === 'stage' ? '已暂存 ' + processed + ' 个文件' : '已取消暂存 ' + processed + ' 个文件')
          await refreshStatusOnly()
        } catch (caught) {
          if (sessionIdRef.current === requestSession) {
            setError(errorText(caught))
            if (processed > 0) await refreshStatusOnly()
          }
        } finally {
          stagingRef.current = false
        }
      }

      async function discardPath(path) {
        if (!path || busy || readOnlyGit) return
        if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
          if (!window.confirm('确定放弃 ' + path + ' 的未暂存修改吗？此操作无法撤销。')) return
        }
        const ok = await perform('discard', { path: path }, '已放弃 ' + path + ' 的未暂存修改')
        if (ok) void syncOpenTabs()
      }

      async function openFile(path, options) {
        setError('')
        setDefChoices(null)
        const requestSession = sessionId
        const existing = tabs.find(function (tab) { return tab.path === path })
        setActivePath(path)
        setCenterView('file')
        if (options && typeof options.line === 'number' && options.line > 0) {
          setJumpTarget({ path: path, line: options.line, seq: Date.now() })
        }
        if (existing && !existing.error) {
          if (existing.text !== existing.original || existing.loading || existing.saving) return
          // Refresh clean tabs in the background so edits made by the agent show up immediately.
          try {
            const refreshed = await apiGet('api/dsh-ide/file', { sessionId: sessionId, path: path })
            if (sessionIdRef.current !== requestSession) return
            if (refreshed.version !== existing.version) {
              setTabs(function (previous) {
                return previous.map(function (tab) {
                  if (tab.path !== path || tab.text !== tab.original || tab.saving) return tab
                  return Object.assign({}, tab, {
                    text: refreshed.text,
                    original: refreshed.text,
                    version: refreshed.version,
                    staleExternal: false,
                    error: '',
                  })
                })
              })
            }
          } catch {
            // Keep existing content if background refresh fails.
          }
          return
        }
        setTabs(function (previous) {
          if (previous.some(function (tab) { return tab.path === path })) {
            return previous.map(function (tab) { return tab.path === path ? Object.assign({}, tab, { loading: true, error: '' }) : tab })
          }
          return previous.concat([{ path: path, text: '', original: '', version: null, loading: true, error: '', saving: false, staleExternal: false }])
        })
        try {
          const payload = await apiGet('api/dsh-ide/file', { sessionId: sessionId, path: path })
          if (sessionIdRef.current !== requestSession) return
          setTabs(function (previous) {
            return previous.map(function (tab) {
              return tab.path === path ? Object.assign({}, tab, {
                text: payload.text, original: payload.text, version: payload.version, loading: false, error: '', staleExternal: false,
              }) : tab
            })
          })
        } catch (caught) {
          if (sessionIdRef.current !== requestSession) return
          setTabs(function (previous) {
            return previous.map(function (tab) { return tab.path === path ? Object.assign({}, tab, { loading: false, error: errorText(caught) }) : tab })
          })
        }
      }

      async function createFile(path) {
        const trimmed = String(path || '').trim()
        if (!trimmed || busy || !sessionId) return
        const payload = await perform('file-write', { path: trimmed, content: '' }, '已创建 ' + trimmed)
        if (payload) void openFile(trimmed)
      }

      async function renameTab(tab) {
        if (!tab || tab.saving || tab.version === null || tab.text !== tab.original || busy) return
        if (typeof window === 'undefined' || typeof window.prompt !== 'function') return
        const next = window.prompt('将文件重命名或移动到：', tab.path)
        if (next === null) return
        const to = next.trim()
        if (!to || to === tab.path) return
        const payload = await perform('file-move', { from: tab.path, to: to, version: tab.version }, '已移动为 ' + to)
        if (payload && payload.data) {
          setTabs(function (previous) {
            return previous.map(function (item) {
              return item.path === tab.path ? Object.assign({}, item, {
                path: to,
                version: payload.data.version || item.version,
                staleExternal: false,
                error: '',
              }) : item
            })
          })
          if (activePath === tab.path) setActivePath(to)
        }
      }

      async function deleteTab(tab) {
        if (!tab || tab.saving || tab.version === null || busy) return
        if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
          if (!window.confirm('确定删除文件 ' + tab.path + ' 吗？')) return
        }
        const payload = await perform('file-delete', { path: tab.path, version: tab.version }, '已删除 ' + tab.path)
        if (payload) {
          const remaining = tabs.filter(function (item) { return item.path !== tab.path })
          setTabs(remaining)
          if (activePath === tab.path) {
            const next = remaining.length > 0 ? remaining[remaining.length - 1].path : null
            setActivePath(next)
            if (next === null) setCenterView('empty')
          }
        }
      }

      async function goToDefinition(tab, offset) {
        if (!tab || !sessionId) return
        setDefChoices(null)
        const requestSession = sessionId
        const hit = symbolAtOffset(tab.text, offset)
        if (!hit) {
          showNotice('请先将光标移到方法名或引入路径上')
          return
        }
        if (hit.kind === 'specifier') {
          const target = resolveImportPath(tab.path, hit.specifier, files)
          if (target) {
            void openFile(target)
            showNotice('已跳转到 ' + target)
          } else {
            showNotice('未找到模块 ' + hit.specifier)
          }
          return
        }

        const imports = parseImports(tab.text)
        const lowerTabPath = String(tab.path || '').toLowerCase()

        // 0. MyBatis Mapper <-> XML bidirectional jump:
        //    - In `*Mapper.java` when cursor is already on the method declaration line -> jump to `*Mapper.xml`
        //    - In `*Mapper.xml` -> jump to `*Mapper.java`
        const mbCounterpart = findMyBatisCounterpart(tab.path, tab.text, files)
        if (mbCounterpart) {
          const onOwnDecl = lowerTabPath.endsWith('.xml') || findDefinitionLine(tab.text, hit.name, null) === hit.line
          if (onOwnDecl) {
            try {
              const payload = await apiGet('api/dsh-ide/file', { sessionId: requestSession, path: mbCounterpart })
              if (sessionIdRef.current !== requestSession) return
              const found = findDefinitionLine(payload.text, hit.name, null)
              if (found) {
                void openFile(mbCounterpart, { line: found })
                showNotice('已跳转到 ' + mbCounterpart + ':' + found)
                return
              }
            } catch {
              // Fall through to standard resolution.
            }
          }
        }

        let importEntry = imports[hit.name] || null
        let lookupName = hit.name
        if (!importEntry && hit.qualifier && imports[hit.qualifier]) {
          importEntry = imports[hit.qualifier]
          lookupName = hit.name
        } else if (importEntry && importEntry.original) {
          lookupName = importEntry.original
        }

        // 1. Imported symbol -> resolve target file (including Go multi-file packages) and locate definition line.
        if (importEntry) {
          if (importEntry.specifier.startsWith('go:')) {
            const goFiles = resolveGoPackageFiles(importEntry.specifier, files)
            if (goFiles.length === 1) {
              let line = 1
              try {
                const payload = await apiGet('api/dsh-ide/file', { sessionId: requestSession, path: goFiles[0] })
                if (sessionIdRef.current !== requestSession) return
                const found = findDefinitionLine(payload.text, lookupName, null)
                if (found) line = found
              } catch {
                // Fall back to line 1.
              }
              void openFile(goFiles[0], { line: line })
              showNotice('已跳转到 ' + goFiles[0] + (line > 1 ? ':' + line : ''))
              return
            }
            if (goFiles.length > 1) {
              const firstSlash = goFiles[0].lastIndexOf('/')
              const pkgDir = firstSlash === -1 ? '' : goFiles[0].slice(0, firstSlash)
              const escGo = lookupName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
              const goPat = '(?:func|type|var|const)\\s+' + escGo + '\\b|func\\s*\\([^)]*\\)\\s*' + escGo + '\\b'
              try {
                const payload = await apiGet('api/dsh-ide/search', {
                  sessionId: requestSession,
                  path: pkgDir || undefined,
                  include: '*.go',
                  pattern: goPat,
                  limit: 10,
                })
                if (sessionIdRef.current !== requestSession) return
                const matches = payload.data && Array.isArray(payload.data.matches) ? payload.data.matches : []
                const hitGo = matches.find(function (m) { return goFiles.includes(m.path) }) || matches[0]
                if (hitGo) {
                  void openFile(hitGo.path, { line: hitGo.line })
                  showNotice('已跳转到 ' + hitGo.path + ':' + hitGo.line)
                  return
                }
              } catch {
                // Fall through to opening first package file.
              }
              void openFile(goFiles[0], { line: 1 })
              showNotice('已跳转到 ' + goFiles[0])
              return
            }
          }
          const targetPath = resolveImportPath(tab.path, importEntry.specifier, files)
          if (targetPath) {
            let line = 1
            try {
              const payload = await apiGet('api/dsh-ide/file', { sessionId: requestSession, path: targetPath })
              if (sessionIdRef.current !== requestSession) return
              const found = findDefinitionLine(payload.text, lookupName, null)
              if (found) line = found
            } catch {
              // Still open target file at line 1 if pre-read fails.
            }
            void openFile(targetPath, { line: line })
            showNotice('已跳转到 ' + targetPath + (line > 1 ? ':' + line : ''))
            return
          }
        }

        // 1b. Variable type inference (`userService.getUserById()` -> `UserService.java`) and Java same-package / wildcard class resolution.
        let inferredType = null
        let inferredMethod = null
        if (hit.qualifier && !imports[hit.qualifier]) {
          inferredType = inferVarType(tab.text, hit.qualifier)
          if (!inferredType && /^[a-z]/.test(hit.qualifier)) {
            const pascal = hit.qualifier[0].toUpperCase() + hit.qualifier.slice(1)
            if (resolveTypeFile(tab.path, pascal, tab.text, files, imports)) inferredType = pascal
          }
          inferredMethod = hit.name
        } else if (/^[A-Z]/.test(hit.name) && (lowerTabPath.endsWith('.java') || lowerTabPath.endsWith('.kt'))) {
          inferredType = hit.name
          inferredMethod = hit.name
        }
        if (inferredType) {
          const typePath = resolveTypeFile(tab.path, inferredType, tab.text, files, imports)
          if (typePath && typePath !== tab.path) {
            let line = 1
            try {
              const payload = await apiGet('api/dsh-ide/file', { sessionId: requestSession, path: typePath })
              if (sessionIdRef.current !== requestSession) return
              const found = findDefinitionLine(payload.text, inferredMethod, null)
              if (found) {
                line = found
              } else if (inferredMethod !== inferredType) {
                // Check 1-hop Java extends/implements parent classes on the resolved target type.
                const targetImports = parseImports(payload.text)
                for (const parentType of extractJavaParents(payload.text)) {
                  const parentPath = resolveTypeFile(typePath, parentType, payload.text, files, targetImports)
                  if (!parentPath || parentPath === typePath) continue
                  try {
                    const pPayload = await apiGet('api/dsh-ide/file', { sessionId: requestSession, path: parentPath })
                    if (sessionIdRef.current !== requestSession) return
                    const pLine = findDefinitionLine(pPayload.text, inferredMethod, null)
                    if (pLine) {
                      void openFile(parentPath, { line: pLine })
                      showNotice('已跳转到 ' + parentPath + ':' + pLine)
                      return
                    }
                  } catch {
                    // Continue checking other parents.
                  }
                }
              }
            } catch {
              // Open at line 1 if pre-read fails.
            }
            void openFile(typePath, { line: line })
            showNotice('已跳转到 ' + typePath + (line > 1 ? ':' + line : ''))
            return
          }
        }

        // 2. Same-file definition.
        const localLine = findDefinitionLine(tab.text, hit.name, hit.line)
        if (localLine) {
          setJumpTarget({ path: tab.path, line: localLine, seq: Date.now() })
          showNotice('已跳转到第 ' + localLine + ' 行')
          return
        }

        // 2b. Java/Kotlin current-class extends/implements parent lookup (e.g. inherited `this.save(...)`).
        if ((lowerTabPath.endsWith('.java') || lowerTabPath.endsWith('.kt')) && (!hit.qualifier || hit.qualifier === 'this' || hit.qualifier === 'super')) {
          for (const parentType of extractJavaParents(tab.text)) {
            const parentPath = resolveTypeFile(tab.path, parentType, tab.text, files, imports)
            if (!parentPath || parentPath === tab.path) continue
            try {
              const pPayload = await apiGet('api/dsh-ide/file', { sessionId: requestSession, path: parentPath })
              if (sessionIdRef.current !== requestSession) return
              const pLine = findDefinitionLine(pPayload.text, hit.name, null)
              if (pLine) {
                void openFile(parentPath, { line: pLine })
                showNotice('已跳转到 ' + parentPath + ':' + pLine)
                return
              }
            } catch {
              // Continue.
            }
          }
        }

        // 3. Fallback: search workspace for a matching symbol definition (JS/TS, Java/C#/C++, Go, Rust, Python, SQL, MyBatis XML).
        // Kept strictly free of nested quantifiers so the regex guard always accepts it.
        const escaped = hit.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const defPattern = '(?:function|class|const|let|var|type|interface|enum|record|struct|trait|def|fn|func)\\s+' + escaped + '\\b'
          + '|func\\s*\\([^)]*\\)\\s*' + escaped + '\\b'
          + '|(?:public|private|protected|static|final|abstract|default|override|async|void|boolean|int|long|double|float|[A-Z][A-Za-z0-9_<>?,.[\\] ]{0,60})\\s+' + escaped + '\\s*\\('
          + '|\\b' + escaped + '\\s*:\\s*(?:async\\s+)?function\\b'
          + '|(?:TABLE|VIEW|FUNCTION|PROCEDURE)\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?[`"\\[]?' + escaped + '\\b'
          + '|\\bid=["\']' + escaped + '["\']'
        const isSql = lowerTabPath.endsWith('.sql')
        const modRoot = inferModuleRoot(tab.path)
        const stages = []
        if (lowerTabPath.endsWith('.java')) {
          if (modRoot) stages.push({ path: modRoot, include: '*.java' })
          stages.push({ include: '*.java' }, { include: '*.xml' })
        } else if (lowerTabPath.endsWith('.kt')) {
          if (modRoot) stages.push({ path: modRoot, include: '*.kt' })
          stages.push({ include: '*.kt' }, { include: '*.java' }, { include: '*.xml' })
        } else if (lowerTabPath.endsWith('.go')) {
          if (modRoot) stages.push({ path: modRoot, include: '*.go' })
          stages.push({ include: '*.go' })
        } else if (lowerTabPath.endsWith('.py') || lowerTabPath.endsWith('.pyi')) {
          if (modRoot) stages.push({ path: modRoot, include: '*.py' })
          stages.push({ include: '*.py' })
        } else if (lowerTabPath.endsWith('.rs')) {
          if (modRoot) stages.push({ path: modRoot, include: '*.rs' })
          stages.push({ include: '*.rs' })
        } else if (isSql) {
          stages.push({ include: '*.sql' }, { include: '*.xml' })
        } else if (lowerTabPath.endsWith('.xml')) {
          if (modRoot) stages.push({ path: modRoot, include: '*.java' })
          stages.push({ include: '*.java' }, { include: '*.xml' })
        }
        stages.push({})

        for (const stage of stages) {
          try {
            const params = {
              sessionId: requestSession,
              pattern: defPattern,
              case_insensitive: isSql ? '1' : '0',
              limit: 20,
            }
            if (stage.path) params.path = stage.path
            if (stage.include) params.include = stage.include
            const payload = await apiGet('api/dsh-ide/search', params)
            if (sessionIdRef.current !== requestSession) return
            const rawMatches = payload.data && Array.isArray(payload.data.matches) ? payload.data.matches : []
            const filtered = rawMatches.filter(function (item) { return item.path !== tab.path || item.line !== hit.line })
            const ranked = rankDefMatches(filtered, tab.path, hit.qualifier)
            if (ranked.length === 1) {
              void openFile(ranked[0].path, { line: ranked[0].line })
              showNotice('已跳转到 ' + ranked[0].path + ':' + ranked[0].line)
              return
            }
            if (ranked.length > 1) {
              setDefChoices({ symbol: hit.name, items: ranked.slice(0, 10) })
              showNotice('找到 ' + ranked.length + ' 处定义，请在上方选择')
              return
            }
          } catch {
            // Try next stage.
          }
        }
        showNotice('未找到 ' + hit.name + ' 的定义')
      }

      function viewFileDiff(path) {
        if (!path || !status) return
        const mode = untracked.includes(path)
          ? 'untracked'
          : (staged.includes(path) && !unstaged.includes(path) ? 'staged' : 'worktree')
        showChange({ mode: mode, path: path })
      }

      function updateTabText(path, text) {
        setTabs(function (previous) {
          return previous.map(function (tab) { return tab.path === path ? Object.assign({}, tab, { text: text }) : tab })
        })
      }

      async function saveTab(tab) {
        if (!tab || tab.saving || tab.version === null) return
        if (tab.text === tab.original) return
        const requestSession = sessionId
        const snapshot = tab.text
        setTabs(function (previous) {
          return previous.map(function (item) { return item.path === tab.path ? Object.assign({}, item, { saving: true, error: '' }) : item })
        })
        try {
          const payload = await apiPost('api/dsh-ide/file-write', {
            sessionId: sessionId, path: tab.path, content: snapshot, version: tab.version,
          })
          if (sessionIdRef.current !== requestSession) return
          setTabs(function (previous) {
            return previous.map(function (item) {
              return item.path === tab.path ? Object.assign({}, item, {
                version: payload.data.version, original: snapshot, saving: false, error: '', staleExternal: false,
              }) : item
            })
          })
          showNotice('已保存 ' + tab.path)
          setTick(function (value) { return value + 1 })
        } catch (caught) {
          if (sessionIdRef.current !== requestSession) return
          const msg = errorText(caught)
          const conflict = msg.includes('IDE_VERSION_CONFLICT')
          setTabs(function (previous) {
            return previous.map(function (item) {
              return item.path === tab.path ? Object.assign({}, item, {
                saving: false,
                error: msg,
                staleExternal: conflict ? true : item.staleExternal,
              }) : item
            })
          })
        }
      }

      async function reloadTab(tab) {
        if (tab && tab.text !== tab.original && typeof window !== 'undefined' && typeof window.confirm === 'function') {
          if (!window.confirm('放弃未保存的修改并重新加载？')) return
        }
        const requestSession = sessionId
        try {
          const payload = await apiGet('api/dsh-ide/file', { sessionId: sessionId, path: tab.path })
          if (sessionIdRef.current !== requestSession) return
          setTabs(function (previous) {
            return previous.map(function (item) {
              return item.path === tab.path ? Object.assign({}, item, {
                text: payload.text, original: payload.text, version: payload.version, loading: false, error: '', staleExternal: false,
              }) : item
            })
          })
        } catch (caught) {
          if (sessionIdRef.current !== requestSession) return
          setTabs(function (previous) {
            return previous.map(function (item) { return item.path === tab.path ? Object.assign({}, item, { error: errorText(caught) }) : item })
          })
        }
      }

      function closeTab(path) {
        const tab = tabs.find(function (item) { return item.path === path })
        if (tab && tab.text !== tab.original && typeof window !== 'undefined' && typeof window.confirm === 'function') {
          if (!window.confirm('放弃未保存的修改？')) return
        }
        const remaining = tabs.filter(function (item) { return item.path !== path })
        setTabs(remaining)
        if (activePath === path) {
          const next = remaining.length > 0 ? remaining[remaining.length - 1].path : null
          setActivePath(next)
          if (next === null) setCenterView('empty')
        }
      }

      function showChange(item) {
        setSelectedChange(item)
        setSelectedCommit(null)
        setCenterView('diff')
      }

      function showCommit(commit) {
        setSelectedCommit(commit)
        setSelectedChange(null)
        setCenterView('diff')
      }

      function showGitTab(next) {
        setGitTab(next)
        if (next === 'history' && commits.length > 0 && (!selectedCommit || selectedChange)) {
          showCommit(commits[0])
        }
      }

      // The side panel is the user's to open or close: the active activity icon
      // collapses it, another icon switches the view and opens it.
      function selectActivity(next) {
        if (activity === next && !leftCollapsed) {
          setLeftCollapsed(true)
          return
        }
        setActivity(next)
        setLeftCollapsed(false)
      }

      function maxSidebarWidth() {
        const workspace = workspaceRef.current
        const available = workspace && typeof workspace.getBoundingClientRect === 'function'
          ? workspace.getBoundingClientRect().width
          : 0
        if (!(available > 0)) return SIDEBAR_MAX_WIDTH
        return Math.max(
          SIDEBAR_MIN_WIDTH,
          Math.min(SIDEBAR_MAX_WIDTH, available - WORKSPACE_CHROME_WIDTH - EDITOR_MIN_WIDTH),
        )
      }

      function resizeBy(delta) {
        const max = maxSidebarWidth()
        setSidebarWidth(function (width) {
          return Math.min(max, Math.max(SIDEBAR_MIN_WIDTH, width + delta))
        })
      }

      function stopResize() {
        if (typeof stopResizeRef.current === 'function') stopResizeRef.current()
        stopResizeRef.current = null
      }

      /** Drag the splitter: the width follows the pointer and leaves the editor at least 160px. */
      function startResize(event) {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        stopResize()
        const max = maxSidebarWidth()
        const startX = event.clientX
        const startWidth = sidebarWidth
        // Keep receiving the drag outside the splitter and even outside the window.
        if (event.currentTarget && typeof event.currentTarget.setPointerCapture === 'function' && event.pointerId !== undefined) {
          try { event.currentTarget.setPointerCapture(event.pointerId) } catch {}
        }
        const onMove = function (moveEvent) {
          const next = Math.round(startWidth + (moveEvent.clientX - startX))
          setSidebarWidth(Math.min(max, Math.max(SIDEBAR_MIN_WIDTH, next)))
        }
        const onUp = function () {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
          window.removeEventListener('pointercancel', onUp)
          stopResizeRef.current = null
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onUp)
        stopResizeRef.current = function () {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
          window.removeEventListener('pointercancel', onUp)
        }
      }

      useEffect(function () { return stopResize }, [])

      async function runSearch() {
        const text = query.trim()
        if (!text) {
          setSearchResults(null)
          return
        }
        if (searching || !sessionId) return
        const requestSession = sessionId
        setError('')
        setSearching(true)
        try {
          const pattern = searchRegex ? text : text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          const params = {
            sessionId: sessionId,
            pattern: pattern,
            case_insensitive: searchCaseSensitive ? '0' : '1',
            limit: 80,
          }
          if (searchInclude.trim() !== '') params.include = searchInclude.trim()
          const payload = await apiGet('api/dsh-ide/search', params)
          if (sessionIdRef.current !== requestSession) return
          setSearchResults({
            matches: payload.data && Array.isArray(payload.data.matches) ? payload.data.matches : [],
            truncated: payload.truncated === true,
          })
        } catch (caught) {
          if (sessionIdRef.current === requestSession) {
            setError(errorText(caught))
            setSearchResults(null)
          }
        } finally {
          if (sessionIdRef.current === requestSession) setSearching(false)
        }
      }

      async function switchBranch(name) {
        if (!name || name === currentBranch || busy) return
        const ok = await perform('branch', { action: 'switch', name: name }, '已切换到分支 ' + name)
        if (ok) {
          setSelectedChange(null)
          setSelectedCommit(null)
          setCenterView(function (view) { return view === 'diff' ? 'empty' : view })
        }
      }

      async function createBranch() {
        const name = newBranch.trim()
        if (!name || busy) return
        if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
          const base = currentBranch ? '基于当前分支 ' + currentBranch + ' ' : ''
          if (!window.confirm('确定' + base + '创建新分支 ' + name + ' 吗？')) return
        }
        const ok = await perform('branch', { action: 'create', name: name }, '已创建分支 ' + name)
        if (ok) setNewBranch('')
      }

      async function submitCommit() {
        if (!message.trim() || busy) return
        const ok = await perform('commit', { message: message }, '提交成功')
        if (ok) {
          setMessage('')
          setSelectedChange(null)
          setSelectedCommit(null)
          if (centerView === 'diff') setCenterView('empty')
        }
      }

      async function startMerge() {
        // The picker shows the first candidate until the user chooses another;
        // the merge must use that visible value, not only an explicit choice.
        const branch = mergeTarget.trim()
        if (!branch || busy || readOnlyGit) return
        const payload = await perform('merge', { action: 'start', branch: branch }, '已发起合并 ' + branch)
        if (payload && payload.data) {
          setMergeResult(payload.data)
          if (payload.data.state === 'conflicted') {
            setNotice('合并 ' + branch + ' 产生冲突，请解决冲突文件后点「继续合并」')
          } else if (payload.data.state === 'up-to-date') {
            setNotice(branch + ' 已包含在当前分支中，无需合并')
          } else {
            setNotice('合并 ' + branch + ' 完成')
          }
        }
      }

      async function continueMerge() {
        if (busy || readOnlyGit) return
        const payload = await perform('merge', { action: 'continue' }, '合并完成')
        if (payload && payload.data) setMergeResult(payload.data)
      }

      async function abortMerge() {
        if (busy || readOnlyGit) return
        if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
          if (!window.confirm('确定要中止当前合并吗？工作区将回到合并前的状态。')) return
        }
        const payload = await perform('merge', { action: 'abort' }, '已中止合并')
        if (payload && payload.data) setMergeResult(null)
      }

      if (!sessionId) {
        return h('div', { className: 'dsh-ide-kit-panel' },
          h('style', null, CSS),
          h('div', { className: 'dsh-ide-kit-center-empty' },
            h(Icon, { name: 'code', size: 42 }),
            h('div', { className: 'dsh-ide-kit-empty-title' }, 'IDE 工作台'),
            h('div', { className: 'dsh-ide-kit-empty-desc' }, '请先在左侧打开或新建一个会话，再回到此面板查看工作区与编辑文件。'),
          ),
        )
      }

      const canWriteFiles = capabilities.fileWrite !== false
      const readOnlyGit = !status || status.writeAllowed === false || capabilities.gitWrite === false
      const staged = status && Array.isArray(status.staged) ? status.staged : []
      const unstaged = status && Array.isArray(status.unstaged) ? status.unstaged : []
      const untracked = status && Array.isArray(status.untracked) ? status.untracked : []
      const conflicts = status && Array.isArray(status.conflicts) ? status.conflicts : []
      const groups = []
      if (conflicts.length > 0) groups.push({ key: 'conflicts', title: '冲突', items: conflicts, mode: 'worktree', action: 'stage' })
      if (staged.length > 0) groups.push({ key: 'staged', title: '已暂存', items: staged, mode: 'staged', action: 'unstage' })
      if (unstaged.length > 0) groups.push({ key: 'unstaged', title: '未暂存', items: unstaged, mode: 'worktree', action: 'stage' })
      if (untracked.length > 0) groups.push({ key: 'untracked', title: '未跟踪', items: untracked, mode: 'untracked', action: 'stage' })
      const totalChanges = staged.length + unstaged.length + untracked.length + conflicts.length
      const repoPath = status && typeof status.repository === 'string' ? status.repository : ''
      const repoLabel = shortRepoLabel(repoPath)
      const currentBranch = status && status.branch
        ? (status.branch.detached ? '（分离 HEAD）' : (status.branch.head || '（无分支）'))
        : ''
      const branchOptions = branches.map(function (branch) { return branch.name })
      if (currentBranch && !branchOptions.includes(currentBranch)) branchOptions.unshift(currentBranch)
      const activeTab = tabs.find(function (tab) { return tab.path === activePath }) || null
      const selectedChangeKey = selectedChange ? selectedChange.mode + '\u0000' + selectedChange.path : ''
      const currentCommit = selectedCommit && selectedCommit.sha ? selectedCommit.sha : ''
      const merging = !!(status && status.operation && status.operation.merging)
      const mergeCandidates = branches.map(function (branch) { return branch.name }).filter(function (name) { return name !== currentBranch })
      const mergeTarget = mergeCandidates.includes(mergeBranch) ? mergeBranch : (mergeCandidates[0] || '')

      function renderMergePanel() {
        return h('div', { className: 'dsh-ide-kit-merge-panel' },
          merging
            ? h('div', { className: 'dsh-ide-kit-merge-box' },
              h('div', { className: 'dsh-ide-kit-merge-banner dsh-ide-kit-merge-banner-warn' },
                h(Icon, { name: 'warning', size: 14 }),
                h('span', null, '合并进行中' + (conflicts.length > 0 ? '，有 ' + conflicts.length + ' 个冲突文件' : '')),
              ),
              conflicts.length > 0 ? h('div', { className: 'dsh-ide-kit-merge-conflicts' },
                h('div', { className: 'dsh-ide-kit-merge-label' }, '冲突文件（点击打开编辑）'),
                conflicts.map(function (path) {
                  return h('button', {
                    key: path,
                    type: 'button',
                    className: 'dsh-ide-kit-merge-conflict-row',
                    title: '打开 ' + path + ' 解决冲突',
                    onClick: function () { void openFile(path) },
                  },
                    h('span', { className: 'dsh-ide-kit-row-dot dsh-ide-kit-row-dot-conflicts' }),
                    h('span', { className: 'dsh-ide-kit-row-path' }, path),
                  )
                }),
                h('div', { className: 'dsh-ide-kit-merge-hint' }, '编辑并保存后，在「变更」页暂存这些文件，再点「继续合并」。'),
              ) : null,
              h('div', { className: 'dsh-ide-kit-merge-actions' },
                h('button', {
                  type: 'button',
                  className: 'dsh-ide-kit-btn dsh-ide-kit-btn-primary',
                  disabled: busy || readOnlyGit || conflicts.length > 0,
                  title: conflicts.length > 0 ? '请先解决并暂存冲突文件' : '完成当前合并',
                  onClick: function () { void continueMerge() },
                }, '继续合并'),
                h('button', {
                  type: 'button',
                  className: 'dsh-ide-kit-btn dsh-ide-kit-btn-danger',
                  disabled: busy || readOnlyGit,
                  onClick: function () { void abortMerge() },
                }, '中止合并'),
              ),
            )
            : h('div', { className: 'dsh-ide-kit-merge-box' },
              h('div', { className: 'dsh-ide-kit-merge-label' }, '将其他分支合并到当前分支'),
              h('div', { className: 'dsh-ide-kit-merge-current' },
                h(Icon, { name: 'gitBranch', size: 13 }),
                h('span', null, '当前分支 ' + (currentBranch || '（未知）')),
              ),
              h(Dropdown, {
                value: mergeTarget,
                options: mergeCandidates.map(function (name) { return { value: name, label: name } }),
                onChange: function (name) { setMergeBranch(name) },
                disabled: busy || readOnlyGit || mergeCandidates.length === 0,
                ariaLabel: '选择要合并的分支',
                icon: 'gitBranch',
                block: true,
                emptyLabel: '没有其他分支',
                placeholder: '没有其他分支',
              }),
              h('button', {
                type: 'button',
                className: 'dsh-ide-kit-btn dsh-ide-kit-btn-primary',
                disabled: busy || readOnlyGit || mergeCandidates.length === 0,
                onClick: function () { void startMerge() },
              }, busy ? '处理中…' : '开始合并'),
              readOnlyGit ? h('div', { className: 'dsh-ide-kit-merge-hint' }, '当前会话工作区是仓库子目录，不能执行合并。') : null,
            ),
          mergeResult && !merging
            ? h('div', { className: 'dsh-ide-kit-merge-result' },
              h(Icon, { name: 'check', size: 13 }),
              h('span', null,
                mergeResult.state === 'conflicted'
                  ? '合并产生冲突'
                  : mergeResult.state === 'aborted'
                    ? '合并已中止'
                    : mergeResult.state === 'up-to-date'
                      ? '已是最新'
                      : '合并完成' + (mergeResult.head ? '，HEAD ' + String(mergeResult.head).slice(0, 7) : ''),
              ),
            )
            : null,
        )
      }

      function renderChangeGroup(group) {
        return h('div', { key: group.key, className: 'dsh-ide-kit-group' },
          h('div', { className: 'dsh-ide-kit-group-head' },
            h('span', { className: 'dsh-ide-kit-group-title' }, group.title),
            h('span', { className: 'dsh-ide-kit-group-count' }, String(group.items.length)),
            readOnlyGit ? null : h('button', {
              type: 'button',
              className: 'dsh-ide-kit-link',
              disabled: busy,
              onClick: function () { stagePaths(group.action, group.items) },
            }, group.action === 'stage' ? '全部暂存' : '全部取消暂存'),
          ),
          group.items.map(function (path) {
            const key = group.mode + '\u0000' + path
            const active = selectedChangeKey === key
            return h('div', { key: group.key + ':' + path, className: 'dsh-ide-kit-row' + (active ? ' dsh-ide-kit-row-active' : '') },
              h('button', {
                type: 'button',
                className: 'dsh-ide-kit-row-main',
                title: path,
                onClick: function () { showChange({ mode: group.mode, path: path }) },
              },
                h('span', { className: 'dsh-ide-kit-row-dot dsh-ide-kit-row-dot-' + group.key }),
                h('span', { className: 'dsh-ide-kit-row-path' }, path),
              ),
              readOnlyGit || group.key !== 'unstaged' ? null : h('button', {
                type: 'button',
                className: 'dsh-ide-kit-row-action',
                title: '放弃未暂存修改',
                'aria-label': '放弃 ' + path + ' 的未暂存修改',
                disabled: busy,
                onClick: function () { void discardPath(path) },
              }, '↺'),
              readOnlyGit ? null : h('button', {
                type: 'button',
                className: 'dsh-ide-kit-row-action',
                title: group.action === 'stage' ? '暂存' : '取消暂存',
                'aria-label': (group.action === 'stage' ? '暂存 ' : '取消暂存 ') + path,
                disabled: busy,
                onClick: function () { void stagePaths(group.action, [path]) },
              }, group.action === 'stage' ? '+' : '−'),
            )
          }),
        )
      }

      function renderCommitRow(commit) {
        const active = currentCommit === commit.sha
        const date = typeof commit.authorDate === 'string' ? commit.authorDate.replace('T', ' ').slice(0, 16) : ''
        return h('button', {
          key: commit.sha,
          type: 'button',
          className: 'dsh-ide-kit-commit-row' + (active ? ' dsh-ide-kit-row-active' : ''),
          onClick: function () { showCommit(commit) },
          title: commit.subject,
        },
          h('div', { className: 'dsh-ide-kit-commit-subject' }, commit.subject + (commit.parents && commit.parents.length > 1 ? '（合并）' : '')),
          h('div', { className: 'dsh-ide-kit-commit-meta' }, String(commit.sha).slice(0, 7) + ' · ' + commit.authorName + ' · ' + date),
        )
      }

      function renderSearch() {
        return h('div', { className: 'dsh-ide-kit-side-inner' },
          h('div', { className: 'dsh-ide-kit-side-head' }, h('span', { className: 'dsh-ide-kit-side-title' }, '搜索')),
          h('div', { className: 'dsh-ide-kit-search-box' },
            h('input', {
              className: 'dsh-ide-kit-search-input',
              value: query,
              placeholder: searchRegex ? '输入正则表达式…' : '搜索文件内容…',
              'aria-label': '搜索',
              onChange: function (event) {
                const next = event.target.value
                setQuery(next)
                if (next.trim() === '') setSearchResults(null)
              },
              onKeyDown: function (event) { if (event.key === 'Enter') { event.preventDefault(); void runSearch() } },
            }),
            h('button', {
              type: 'button',
              className: 'dsh-ide-kit-btn' + (searchCaseSensitive ? ' dsh-ide-kit-btn-primary' : ''),
              title: '区分大小写',
              'aria-label': '区分大小写',
              'aria-pressed': searchCaseSensitive ? 'true' : 'false',
              onClick: function () { setSearchCaseSensitive(function (value) { return !value }) },
            }, 'Aa'),
            h('button', {
              type: 'button',
              className: 'dsh-ide-kit-btn' + (searchRegex ? ' dsh-ide-kit-btn-primary' : ''),
              title: '使用正则表达式',
              'aria-label': '使用正则表达式',
              'aria-pressed': searchRegex ? 'true' : 'false',
              onClick: function () { setSearchRegex(function (value) { return !value }) },
            }, '.*'),
            h('button', {
              type: 'button',
              className: 'dsh-ide-kit-btn dsh-ide-kit-btn-primary',
              disabled: searching || query.trim() === '',
              onClick: function () { void runSearch() },
            }, searching ? '搜索中…' : '搜索'),
          ),
          h('div', { className: 'dsh-ide-kit-search-include' },
            h('input', {
              className: 'dsh-ide-kit-search-input',
              value: searchInclude,
              placeholder: '限定文件（可选，如 *.js 或 src/**）',
              'aria-label': '限定文件',
              onChange: function (event) { setSearchInclude(event.target.value) },
              onKeyDown: function (event) { if (event.key === 'Enter') { event.preventDefault(); void runSearch() } },
            }),
          ),
          h('div', { className: 'dsh-ide-kit-search-results' },
            searchResults === null
              ? h('div', { className: 'dsh-ide-kit-empty' }, '输入关键字后按回车搜索')
              : (searchResults.matches.length === 0
                ? h('div', { className: 'dsh-ide-kit-empty' }, '没有匹配的内容')
                : searchResults.matches.map(function (match, index) {
                  return h('button', {
                    key: index,
                    type: 'button',
                    className: 'dsh-ide-kit-result-row dsh-ide-kit-result-match',
                    title: match.path + ':' + match.line,
                    onClick: function () { void openFile(match.path, { line: match.line }) },
                  },
                    h('div', { className: 'dsh-ide-kit-result-path' }, match.path + ':' + match.line),
                    h('div', { className: 'dsh-ide-kit-result-snippet' }, String(match.text || '').trim().slice(0, 200)),
                  )
                })),
            searchResults && searchResults.truncated ? h('div', { className: 'dsh-ide-kit-empty' }, '结果过多，已截断') : null,
          ),
        )
      }

      function renderCenter() {
        if (centerView === 'file' && activeTab) {
          return h(EditorView, {
            tab: activeTab,
            jumpTarget: jumpTarget,
            canWriteFiles: canWriteFiles,
            canViewDiff: Boolean(status),
            onViewDiff: viewFileDiff,
            onCopyRef: function (ref) { showNotice('已复制 ' + ref) },
            onGoToDefinition: function (tab, offset) { void goToDefinition(tab, offset) },
            defChoices: defChoices,
            onPickDefChoice: function (item) {
              setDefChoices(null)
              if (item && item.path) {
                void openFile(item.path, { line: item.line })
                showNotice('已跳转到 ' + item.path + ':' + item.line)
              }
            },
            onCloseDefChoices: function () { setDefChoices(null) },
            onRename: renameTab,
            onDelete: deleteTab,
            onChange: updateTabText,
            onSave: saveTab,
            onReload: reloadTab,
          })
        }
        if (centerView === 'diff') {
          let title = ''
          if (selectedCommit) title = '提交 ' + String(selectedCommit.sha).slice(0, 7) + ' · ' + selectedCommit.subject
          else if (selectedChange) {
            const modeLabel = selectedChange.mode === 'staged' ? '已暂存' : selectedChange.mode === 'untracked' ? '未跟踪' : '工作区'
            title = selectedChange.path + ' · ' + modeLabel
          }
          const canOpenFile = selectedChange && selectedChange.path && selectedChange.mode !== 'commit'
          return h('div', { className: 'dsh-ide-kit-diff-view' },
            h('div', { className: 'dsh-ide-kit-diff-bar' },
              h('span', { className: 'dsh-ide-kit-diff-title', title: title }, title),
              canOpenFile ? h('button', {
                type: 'button',
                className: 'dsh-ide-kit-btn',
                onClick: function () { void openFile(selectedChange.path) },
              }, '打开文件编辑') : null,
            ),
            h('div', { className: 'dsh-ide-kit-diff-body' }, h(DiffView, { loading: diff.loading, error: diff.error, text: diff.text })),
          )
        }
        return h('div', { className: 'dsh-ide-kit-center-empty' },
          h(Icon, { name: 'code', size: 40 }),
          h('div', { className: 'dsh-ide-kit-empty-title' }, 'IDE 工作台'),
          h('div', { className: 'dsh-ide-kit-empty-desc' }, '从左侧打开文件开始编辑，或从右侧点击改动查看 diff。'),
            h('div', { className: 'dsh-ide-kit-empty-actions' },
              h('button', { type: 'button', className: 'dsh-ide-kit-btn dsh-ide-kit-btn-primary', onClick: function () { setActivity('search'); setLeftCollapsed(false) } }, '搜索文件'),
              h('button', { type: 'button', className: 'dsh-ide-kit-btn', onClick: function () { setActivity('files'); setLeftCollapsed(false) } }, '浏览文件'),
            ),
        )
      }

      function renderGitPanel() {
        if (!status && gitError) {
          return h('div', { className: 'dsh-ide-kit-git' },
            h('div', { className: 'dsh-ide-kit-side-head' }, h('span', { className: 'dsh-ide-kit-side-title' }, '源代码管理')),
            h('div', { className: 'dsh-ide-kit-empty' }, '当前工作区未启用 Git：' + gitError),
          )
        }
        return h('div', { className: 'dsh-ide-kit-git' },
          h('div', { className: 'dsh-ide-kit-git-head' },
            h('button', {
              type: 'button',
              className: 'dsh-ide-kit-git-tab' + (gitTab === 'changes' ? ' dsh-ide-kit-git-tab-active' : ''),
              onClick: function () { setGitTab('changes') },
            }, '变更' + (totalChanges > 0 ? ' ' + totalChanges : '')),
            h('button', {
              type: 'button',
              className: 'dsh-ide-kit-git-tab' + (gitTab === 'history' ? ' dsh-ide-kit-git-tab-active' : ''),
              onClick: function () { showGitTab('history') },
            }, '历史'),
            h('button', {
              type: 'button',
              className: 'dsh-ide-kit-git-tab' + (gitTab === 'merge' ? ' dsh-ide-kit-git-tab-active' : ''),
              onClick: function () { setGitTab('merge') },
              title: '合并分支',
            }, '合并' + (merging ? ' ●' : '')),
          ),
          // The commit box sits above the list: write the message, then pick what goes in.
          gitTab === 'changes'
            ? h('div', { className: 'dsh-ide-kit-commit-box' },
              h('textarea', {
                className: 'dsh-ide-kit-textarea',
                rows: 3,
                value: message,
                placeholder: '提交信息（只提交已暂存内容）',
                'aria-label': '提交信息',
                disabled: busy || readOnlyGit,
                onChange: function (event) { setMessage(event.target.value) },
              }),
              h('div', { className: 'dsh-ide-kit-commit-actions' },
                h('span', { className: 'dsh-ide-kit-hint' }, staged.length > 0 ? staged.length + ' 个文件已暂存' : '没有已暂存文件'),
                h('button', {
                  type: 'button',
                  className: 'dsh-ide-kit-btn dsh-ide-kit-btn-primary',
                  disabled: busy || readOnlyGit || staged.length === 0 || message.trim() === '',
                  onClick: function () { void submitCommit() },
                }, busy ? '处理中…' : '提交'),
              ),
              readOnlyGit ? null : h('div', { className: 'dsh-ide-kit-branch-create' },
                h('input', {
                  className: 'dsh-ide-kit-input',
                  value: newBranch,
                  placeholder: '新分支名称',
                  'aria-label': '新分支名称',
                  disabled: busy,
                  onChange: function (event) { setNewBranch(event.target.value) },
                  onKeyDown: function (event) { if (event.key === 'Enter') { event.preventDefault(); void createBranch() } },
                }),
                h('button', {
                  type: 'button',
                  className: 'dsh-ide-kit-btn',
                  disabled: busy || newBranch.trim() === '',
                  onClick: function () { void createBranch() },
                }, '新建分支'),
              ),
            ) : null,
          h('div', { className: 'dsh-ide-kit-git-list' },
            gitTab === 'merge'
              ? renderMergePanel()
              : gitTab === 'changes'
              ? (groups.length > 0
                ? groups.map(renderChangeGroup)
                : h('div', { className: 'dsh-ide-kit-empty' }, loading ? '正在加载…' : '没有未提交的改动'))
              : (commits.length > 0
                ? commits.map(renderCommitRow)
                : h('div', { className: 'dsh-ide-kit-empty' }, loading ? '正在加载…' : '没有提交记录')),
          ),
        )
      }

      return h('div', { className: 'dsh-ide-kit-panel' + (compact ? ' dsh-ide-kit-panel-compact' : '') },
        h('style', null, CSS),
        h('div', { className: 'dsh-ide-kit-header' },
          h('button', {
            type: 'button',
            className: 'dsh-ide-kit-brand',
            onClick: function () { setLeftCollapsed(function (value) { return !value }) },
            title: leftCollapsed ? '展开侧栏' : '收起侧栏',
            'aria-label': leftCollapsed ? '展开侧栏' : '收起侧栏',
            'aria-expanded': leftCollapsed ? 'false' : 'true',
          },
            h(Icon, { name: 'panelLeft', size: 15 }),
            h('span', { className: 'dsh-ide-kit-brand-text' }, 'IDE'),
            h('span', { className: 'dsh-ide-kit-brand-caret' + (leftCollapsed ? '' : ' dsh-ide-kit-brand-caret-open') }, h(Icon, { name: 'chevron', size: 12 })),
          ),
          h('div', { className: 'dsh-ide-kit-header-repo' },
            h('span', { className: 'dsh-ide-kit-repo-label', title: repoPath || '当前会话' }, repoLabel || (loading ? '加载中…' : '未找到仓库')),
            currentBranch ? h('span', { className: 'dsh-ide-kit-header-branch' },
              h(Dropdown, {
                value: currentBranch,
                options: branchOptions.map(function (name) {
                  return { value: name, label: name, badge: name === currentBranch ? '当前' : undefined }
                }),
                onChange: function (name) { void switchBranch(name) },
                disabled: busy || readOnlyGit || branchOptions.length === 0,
                ariaLabel: '切换分支',
                icon: 'gitBranch',
                placeholder: '选择分支',
              }),
            ) : null,
          ),
          h('div', { className: 'dsh-ide-kit-header-actions' },
            h('button', {
              type: 'button',
              className: 'dsh-ide-kit-icon-btn',
              disabled: loading || busy,
              onClick: function () {
                retryCountRef.current = 0
                setTick(function (value) { return value + 1 })
                void syncOpenTabs()
              },
              title: '刷新状态、文件、历史与已打开的标签',
              'aria-label': '刷新',
            }, h(Icon, { name: 'refresh', size: 15 })),
            h('span', { className: 'dsh-ide-kit-header-divider' }),
            typeof props.onOpenMain === 'function' ? h('button', {
              type: 'button',
              className: 'dsh-ide-kit-icon-btn',
              title: '在主区打开（更宽）',
              'aria-label': '在主区打开',
              onClick: function () { props.onOpenMain() },
            }, h(Icon, { name: 'expand', size: 15 })) : null,
            typeof props.onBack === 'function' ? h('button', {
              type: 'button',
              className: 'dsh-ide-kit-btn dsh-ide-kit-back-btn',
              onClick: function () { props.onBack() },
              title: compact ? '关闭面板' : '返回对话',
            }, h(Icon, { name: 'back', size: 13 }), compact ? '关闭' : '返回对话') : null,
          ),
        ),
        waitingSession ? h('div', { className: 'dsh-ide-kit-notice dsh-ide-kit-notice-warn', role: 'status' }, '正在等待会话激活，将自动重新连接…') : null,
        !canWriteFiles ? h('div', { className: 'dsh-ide-kit-notice dsh-ide-kit-notice-warn', role: 'status' }, '当前会话为只读模式：文件与 Git 写操作已禁用，仅可浏览、搜索和查看 Diff。') : null,
        canWriteFiles && readOnlyGit && status ? h('div', { className: 'dsh-ide-kit-notice dsh-ide-kit-notice-warn', role: 'status' },
          status.subdirectory
            ? '当前会话工作区是仓库子目录（' + status.subdirectory + '）：Git 写操作只读；文件编辑仍可在工作区内使用。'
            : '当前会话无 Git 写权限：Git 写操作只读；文件编辑仍可在工作区内使用。',
        ) : null,
        error ? h('div', { className: 'dsh-ide-kit-error', role: 'alert' }, error) : null,
        h('div', { className: 'dsh-ide-kit-workspace', ref: workspaceRef },
          h('div', { className: 'dsh-ide-kit-activity', role: 'tablist', 'aria-label': '侧栏' },
            h('button', {
              type: 'button',
              className: 'dsh-ide-kit-act' + (activity === 'files' ? ' dsh-ide-kit-act-active' : ''),
              title: '资源管理器',
              'aria-label': '资源管理器',
              onClick: function () { selectActivity('files') },
            }, h(Icon, { name: 'folder', size: 18 })),
            h('button', {
              type: 'button',
              className: 'dsh-ide-kit-act' + (activity === 'search' ? ' dsh-ide-kit-act-active' : ''),
              title: '搜索',
              'aria-label': '搜索',
              onClick: function () { selectActivity('search') },
            }, h(Icon, { name: 'search', size: 18 })),
            h('button', {
              type: 'button',
              className: 'dsh-ide-kit-act' + (activity === 'git' ? ' dsh-ide-kit-act-active' : ''),
              title: '源代码管理',
              'aria-label': '源代码管理',
              onClick: function () { selectActivity('git') },
            }, h(Icon, { name: 'gitBranch', size: 18 })),
          ),
          // Every activity opens in the side panel, as in a desktop IDE: no
          // separate right-hand column.
          leftCollapsed ? null : h('div', { className: 'dsh-ide-kit-sidebar', style: { width: sidebarWidth + 'px' } },
            activity === 'files'
              ? h(FileExplorer, {
                files: files,
                truncated: filesTruncated,
                dirEntries: dirEntries,
                expandedDirs: expandedDirs,
                loadingDirs: loadingDirs,
                onToggleDir: toggleDir,
                loading: filesLoading,
                activePath: activePath,
                onOpen: function (path) { void openFile(path) },
                onCreate: canWriteFiles ? function (path) { void createFile(path) } : undefined,
              })
              : activity === 'search'
                ? renderSearch()
                : renderGitPanel(),
          ),
          leftCollapsed ? null : h('div', {
            className: 'dsh-ide-kit-resizer',
            role: 'separator',
            'aria-orientation': 'vertical',
            'aria-label': '调整侧栏宽度',
            'aria-valuenow': sidebarWidth,
            'aria-valuemin': SIDEBAR_MIN_WIDTH,
            'aria-valuemax': SIDEBAR_MAX_WIDTH,
            tabIndex: 0,
            title: '拖动调整侧栏宽度，方向键微调，双击恢复默认',
            onPointerDown: startResize,
            onDoubleClick: function () { setSidebarWidth(compact ? 220 : 300) },
            onKeyDown: function (event) {
              if (event.key === 'ArrowLeft') {
                event.preventDefault()
                resizeBy(-16)
              } else if (event.key === 'ArrowRight') {
                event.preventDefault()
                resizeBy(16)
              }
            },
          }),
          h('div', { className: 'dsh-ide-kit-center' },
            h('div', { className: 'dsh-ide-kit-tabs', role: 'tablist', 'aria-label': '编辑器标签' },
              tabs.map(function (tab) {
                const active = centerView === 'file' && activePath === tab.path
                return h('div', { key: tab.path, className: 'dsh-ide-kit-tab' + (active ? ' dsh-ide-kit-tab-active' : '') },
                  h('button', {
                    type: 'button',
                    className: 'dsh-ide-kit-tab-label',
                    title: tab.path,
                    onClick: function () { setActivePath(tab.path); setCenterView('file') },
                  }, h(Icon, { name: 'file', size: 12 }), basename(tab.path), tab.text !== tab.original ? h('span', { className: 'dsh-ide-kit-tab-dirty' }, '●') : null),
                  h('button', {
                    type: 'button',
                    className: 'dsh-ide-kit-tab-close',
                    title: '关闭',
                    'aria-label': '关闭 ' + tab.path,
                    onClick: function () { closeTab(tab.path) },
                  }, '×'),
                )
              }),
              centerView === 'diff' ? h('div', { className: 'dsh-ide-kit-tab dsh-ide-kit-tab-active dsh-ide-kit-tab-diff' },
                h('span', { className: 'dsh-ide-kit-tab-label' }, h(Icon, { name: 'file', size: 12 }), 'Diff'),
              ) : null,
            ),
            h('div', { className: 'dsh-ide-kit-center-body' }, renderCenter()),
          ),
        ),
        h('div', { className: 'dsh-ide-kit-statusbar' },
          h('span', { className: 'dsh-ide-kit-status-item dsh-ide-kit-status-branch' }, currentBranch || '无分支'),
          h('span', { className: 'dsh-ide-kit-status-item' }, staged.length + ' 已暂存'),
          h('span', { className: 'dsh-ide-kit-status-item' }, unstaged.length + ' 未暂存'),
          h('span', { className: 'dsh-ide-kit-status-item' }, untracked.length + ' 未跟踪'),
          notice ? h('span', { className: 'dsh-ide-kit-status-item dsh-ide-kit-status-notice', role: 'status', title: notice }, notice) : null,
          h('span', { className: 'dsh-ide-kit-status-spacer' }),
          h('span', { className: 'dsh-ide-kit-status-item dsh-ide-kit-status-path', title: repoPath || '' }, repoPath || ''),
        ),
      )
    }

    const CSS = [
      '.dsh-ide-kit-panel{height:100%;min-height:0;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-sizing:border-box}',
      '.dsh-ide-kit-panel *{box-sizing:border-box}',
      '.dsh-ide-kit-icon{flex:none;display:block}',
      '.dsh-ide-kit-header{display:flex;align-items:center;gap:8px;padding:0 8px;height:42px;flex:none;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}',
      '.dsh-ide-kit-brand{display:inline-flex;align-items:center;gap:5px;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:600;letter-spacing:.02em;cursor:pointer;padding:4px 6px;border-radius:5px}',
      '.dsh-ide-kit-brand:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary)}',
      '.dsh-ide-kit-brand-text{letter-spacing:.06em}',
      '.dsh-ide-kit-brand-caret{display:inline-flex;opacity:.7;transition:transform .12s}',
      '.dsh-ide-kit-brand-caret-open{transform:rotate(180deg)}',
      '.dsh-ide-kit-header-repo{flex:1;min-width:0;display:flex;align-items:center;gap:6px}',
      '.dsh-ide-kit-repo-label{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-header-branch{display:inline-flex;align-items:center;flex:none;min-width:0}',
      '.dsh-ide-kit-dd{position:relative;display:inline-flex;min-width:0;max-width:100%}',
      '.dsh-ide-kit-dd-block{display:flex;width:100%}',
      '.dsh-ide-kit-dd-btn{display:inline-flex;align-items:center;gap:5px;max-width:100%;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:6px;padding:3px 6px;font:inherit;font-size:11px;cursor:pointer}',
      '.dsh-ide-kit-dd-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-dd-btn-open{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l1)}',
      '.dsh-ide-kit-dd-btn:disabled{opacity:.5;cursor:not-allowed}',
      '.dsh-ide-kit-dd-block .dsh-ide-kit-dd-btn{width:100%;border-color:var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:5px 8px;font-size:12px}',
      '.dsh-ide-kit-dd-value{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-ide-kit-dd-caret{display:inline-flex;flex:none;opacity:.7;transition:transform .12s}',
      '.dsh-ide-kit-dd-caret-open{transform:rotate(180deg)}',
      '.dsh-ide-kit-dd-menu{z-index:1000;max-width:320px;max-height:260px;overflow:auto;padding:4px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 10px 28px rgba(0,0,0,.2)}',
      '.dsh-ide-kit-dd-item{display:flex;align-items:center;gap:6px;width:100%;border:0;background:transparent;color:var(--dsw-alias-label-primary);text-align:left;padding:5px 8px 5px 6px;border-radius:5px;font:inherit;font-size:12px;cursor:pointer}',
      '.dsh-ide-kit-dd-item:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-ide-kit-dd-item-selected{color:var(--dsw-alias-brand-primary)}',
      '.dsh-ide-kit-dd-check{width:14px;flex:none;display:inline-flex;align-items:center;justify-content:center}',
      '.dsh-ide-kit-dd-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-ide-kit-dd-badge{flex:none;font-size:10px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1);border-radius:999px;padding:0 6px}',
      '.dsh-ide-kit-dd-empty{padding:6px 8px;color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.dsh-ide-kit-header-actions{display:flex;align-items:center;gap:2px;flex:none}',
      '.dsh-ide-kit-header-divider{width:1px;height:16px;background:var(--dsw-alias-border-l1);margin:0 4px}',
      '.dsh-ide-kit-btn{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-radius:6px;padding:3px 8px;font:inherit;font-size:11px;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:4px;transition:border-color .12s,color .12s}',
      '.dsh-ide-kit-btn:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}',
      '.dsh-ide-kit-btn:disabled{opacity:.4;cursor:not-allowed}',
      '.dsh-ide-kit-btn-primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}',
      '.dsh-ide-kit-btn-danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}',
      '.dsh-ide-kit-back-btn{color:var(--dsw-alias-label-secondary)}',
      '.dsh-ide-kit-icon-btn{border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;padding:4px;border-radius:5px;display:inline-flex;align-items:center;justify-content:center}',
      '.dsh-ide-kit-icon-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-icon-btn:disabled{opacity:.4;cursor:not-allowed}',
      '.dsh-ide-kit-notice{padding:5px 12px;color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-bg-layer-1);border-bottom:1px solid var(--dsw-alias-border-l1);font-size:11px}',
      '.dsh-ide-kit-notice-warn{color:var(--dsw-alias-state-warn-primary)}',
      '.dsh-ide-kit-error{padding:5px 12px;color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-layer-1);border-bottom:1px solid var(--dsw-alias-border-l1);font-size:11px;white-space:pre-wrap;word-break:break-word}',
      '.dsh-ide-kit-error-inline{border:0;background:transparent;padding:10px 12px}',
      '.dsh-ide-kit-workspace{flex:1;min-height:0;display:flex;overflow:hidden}',
      '.dsh-ide-kit-activity{width:38px;flex:none;display:flex;flex-direction:column;align-items:center;gap:2px;padding:4px 0;background:var(--dsw-alias-bg-layer-1);border-right:1px solid var(--dsw-alias-border-l1)}',
      '.dsh-ide-kit-act{width:30px;height:30px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;display:flex;align-items:center;justify-content:center}',
      '.dsh-ide-kit-act:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-act-active{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary);box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary)}',
      // One column for all three views; its width is the user's, set on the splitter.
      '.dsh-ide-kit-sidebar{width:300px;min-width:0;max-width:calc(100% - 203px);flex:none;display:flex;flex-direction:column;min-height:0;background:var(--dsw-alias-bg-base)}',
      '.dsh-ide-kit-resizer{width:5px;flex:none;cursor:col-resize;border-right:1px solid var(--dsw-alias-border-l1);background:transparent;transition:background-color .12s}',
      '.dsh-ide-kit-resizer:hover,.dsh-ide-kit-resizer:focus-visible{background:var(--dsw-alias-brand-primary);outline:none}',
      '.dsh-ide-kit-side-inner{display:flex;flex-direction:column;min-height:0;height:100%}',
      '.dsh-ide-kit-side-head{display:flex;align-items:center;gap:6px;padding:8px 10px 4px}',
      '.dsh-ide-kit-side-title{font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--dsw-alias-label-secondary)}',
      '.dsh-ide-kit-count{margin-left:auto;font-size:10px;color:var(--dsw-alias-label-secondary)}',
      '.dsh-ide-kit-side-filter{display:flex;align-items:center;gap:5px;margin:0 8px 4px;padding:3px 6px;border:1px solid var(--dsw-alias-border-l1);border-radius:5px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}',
      '.dsh-ide-kit-filter-input{flex:1;min-width:0;border:0;outline:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:11px}',
      '.dsh-ide-kit-tree{flex:1;min-height:0;overflow:auto;padding:2px 0 8px}',
      '.dsh-ide-kit-tree-row{display:flex;align-items:center;gap:5px;width:100%;border:0;background:transparent;color:var(--dsw-alias-label-primary);text-align:left;padding:3px 8px;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap;min-height:24px}',
      '.dsh-ide-kit-tree-row:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-ide-kit-tree-row-active{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary);box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary)}',
      '.dsh-ide-kit-tree-chevron{display:inline-block;width:9px;font-size:10px;color:var(--dsw-alias-label-secondary);transition:transform .12s}',
      '.dsh-ide-kit-tree-chevron-open{transform:rotate(90deg)}',
      '.dsh-ide-kit-tree-name{overflow:hidden;text-overflow:ellipsis}',
      '.dsh-ide-kit-tree-result{padding-left:10px}',
      '.dsh-ide-kit-center{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base)}',
      '.dsh-ide-kit-tabs{display:flex;align-items:stretch;height:32px;flex:none;background:var(--dsw-alias-bg-layer-1);border-bottom:1px solid var(--dsw-alias-border-l1);overflow-x:auto;overflow-y:hidden;scrollbar-width:thin}',
      '.dsh-ide-kit-tab{display:flex;align-items:center;border-right:1px solid var(--dsw-alias-border-l1);background:transparent;min-width:0;max-width:200px}',
      '.dsh-ide-kit-tab-active{background:var(--dsw-alias-bg-base);box-shadow:inset 0 2px 0 var(--dsw-alias-brand-primary)}',
      '.dsh-ide-kit-tab-label{display:inline-flex;align-items:center;gap:5px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);padding:0 5px 0 9px;height:100%;font:inherit;font-size:12px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-ide-kit-tab-active .dsh-ide-kit-tab-label{color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-tab-dirty{color:var(--dsw-alias-brand-primary);font-size:9px}',
      '.dsh-ide-kit-tab-close{border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font-size:13px;line-height:1;padding:0 6px 0 2px;height:100%}',
      '.dsh-ide-kit-tab-close:hover{color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-tab-diff{padding:0 10px;gap:5px}',
      '.dsh-ide-kit-tab-diff .dsh-ide-kit-tab-label{cursor:default;color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-center-body{flex:1;min-height:0;display:flex;flex-direction:column}',
      '.dsh-ide-kit-center-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:32px;color:var(--dsw-alias-label-secondary);text-align:center}',
      '.dsh-ide-kit-empty-title{font-size:17px;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-empty-desc{font-size:12px;max-width:360px;line-height:1.6}',
      '.dsh-ide-kit-empty-actions{display:flex;gap:8px;margin-top:4px}',
      '.dsh-ide-kit-empty{padding:16px 12px;color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.dsh-ide-kit-editor{flex:1;min-height:0;display:flex;flex-direction:column}',
      '.dsh-ide-kit-editor-bar{display:flex;align-items:center;gap:8px;padding:5px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);flex-wrap:wrap}',
      '.dsh-ide-kit-editor-path{flex:1;min-width:80px;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}',
      '.dsh-ide-kit-editor-state{font-size:10px;color:var(--dsw-alias-label-secondary)}',
      '.dsh-ide-kit-editor-dirty{color:var(--dsw-alias-state-warn-primary)}',
      '.dsh-ide-kit-editor-body{flex:1;min-height:0;display:flex;overflow:hidden;background:var(--dsw-alias-bg-base)}',
      '.dsh-ide-kit-gutter{margin:0;padding:8px 6px 8px 10px;min-width:40px;text-align:right;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);border-right:1px solid var(--dsw-alias-border-l1);overflow:hidden;user-select:none;flex:none;opacity:.7}',
      '.dsh-ide-kit-code-stage{position:relative;flex:1;min-width:0;min-height:0;overflow:hidden;background:var(--dsw-alias-bg-base)}',
      '.dsh-ide-kit-highlight{position:absolute;inset:0;margin:0;padding:8px 28px 28px 12px;pointer-events:none;overflow:hidden;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.55;tab-size:2;white-space:pre;color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-code{position:relative;width:100%;height:100%;margin:0;border:0;outline:none;resize:none;padding:8px 12px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.55;tab-size:2;white-space:pre;overflow:auto}',
      '.dsh-ide-kit-code-overlay{background:transparent;color:transparent;-webkit-text-fill-color:transparent;caret-color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-code-overlay::selection{background:rgba(100,150,255,.28)}',
      '.dsh-ide-kit-code-wrap{white-space:pre-wrap;word-break:break-word}',
      '.dsh-ide-kit-tok-kw{color:var(--dsw-alias-brand-primary)}',
      '.dsh-ide-kit-tok-type{color:var(--dsw-alias-state-warn-primary)}',
      '.dsh-ide-kit-tok-str{color:var(--dsw-alias-state-success-primary)}',
      '.dsh-ide-kit-tok-num{color:var(--dsw-alias-state-warn-primary)}',
      '.dsh-ide-kit-tok-cmt{color:var(--dsw-alias-label-secondary);opacity:.75;font-style:italic}',
      '.dsh-ide-kit-tok-attr{color:var(--dsw-alias-brand-primary);opacity:.82}',
      '.dsh-ide-kit-md-preview{flex:1;min-height:0;overflow:auto;padding:16px 20px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.7}',
      '.dsh-ide-kit-md-h{margin:16px 0 8px;font-weight:600;line-height:1.35;color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-md-h:first-child{margin-top:0}',
      '.dsh-ide-kit-md-h1{font-size:20px;padding-bottom:6px;border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.dsh-ide-kit-md-h2{font-size:16px;padding-bottom:4px;border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.dsh-ide-kit-md-h3{font-size:14px}',
      '.dsh-ide-kit-md-p{margin:0 0 10px;white-space:pre-wrap;word-break:break-word}',
      '.dsh-ide-kit-md-code{padding:1px 5px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}',
      '.dsh-ide-kit-md-pre{margin:0 0 12px;padding:10px 12px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.55}',
      '.dsh-ide-kit-md-quote{margin:0 0 10px;padding:4px 12px;border-left:3px solid var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);border-radius:0 4px 4px 0}',
      '.dsh-ide-kit-md-list{margin:0 0 10px;padding-left:20px}',
      '.dsh-ide-kit-md-list li{margin:2px 0}',
      '.dsh-ide-kit-md-task{list-style:none;margin-left:-16px}',
      '.dsh-ide-kit-md-check{color:var(--dsw-alias-label-secondary)}',
      '.dsh-ide-kit-md-check-on{color:var(--dsw-alias-state-success-primary)}',
      '.dsh-ide-kit-md-hr{border:0;border-top:1px solid var(--dsw-alias-border-l1);margin:14px 0}',
      '.dsh-ide-kit-md-link{color:var(--dsw-alias-brand-primary);text-decoration:underline}',
      '.dsh-ide-kit-md-table-wrap{overflow:auto;margin:0 0 12px}',
      '.dsh-ide-kit-md-table{border-collapse:collapse;width:100%;font-size:12px}',
      '.dsh-ide-kit-md-table th,.dsh-ide-kit-md-table td{border:1px solid var(--dsw-alias-border-l1);padding:5px 8px;text-align:left}',
      '.dsh-ide-kit-md-table th{background:var(--dsw-alias-bg-layer-1);font-weight:600}',
      '.dsh-ide-kit-status-notice{color:var(--dsw-alias-state-success-primary);max-width:260px}',
      '.dsh-ide-kit-stale-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-warn-primary);font-size:11px}',
      '.dsh-ide-kit-stale-bar>span{flex:1;min-width:140px}',
      '.dsh-ide-kit-find-bar{display:flex;align-items:center;gap:4px;padding:4px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}',
      '.dsh-ide-kit-find-input{flex:1;min-width:80px;font-size:11px;padding:3px 7px}',
      '.dsh-ide-kit-find-count{font-size:11px;color:var(--dsw-alias-label-secondary);min-width:38px;text-align:center}',
      '.dsh-ide-kit-def-picker{border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);font-size:11px}',
      '.dsh-ide-kit-def-picker-head{display:flex;align-items:center;justify-content:space-between;padding:4px 10px;color:var(--dsw-alias-label-secondary);border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.dsh-ide-kit-def-picker-list{max-height:160px;overflow:auto;display:flex;flex-direction:column}',
      '.dsh-ide-kit-def-picker-row{display:flex;align-items:center;gap:10px;width:100%;border:0;background:transparent;color:var(--dsw-alias-label-primary);text-align:left;padding:4px 10px;cursor:pointer;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}',
      '.dsh-ide-kit-def-picker-row:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-ide-kit-def-picker-path{color:var(--dsw-alias-brand-primary);flex:none;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-ide-kit-def-picker-code{flex:1;min-width:0;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-ide-kit-side-add{font-size:15px;line-height:1;padding:1px 5px;font-weight:600}',
      '.dsh-ide-kit-tree-ignored{opacity:.52}',
      '.dsh-ide-kit-tree-loading{font-size:11px;color:var(--dsw-alias-label-secondary);padding:3px 8px}',
      '.dsh-ide-kit-tree-hint{padding:4px 10px;font-size:11px;color:var(--dsw-alias-state-warn-primary);border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.dsh-ide-kit-create-row{display:flex;gap:4px;padding:3px 8px 5px}',
      '.dsh-ide-kit-create-row .dsh-ide-kit-input{flex:1;min-width:0;font-size:11px;padding:3px 6px}',
      '.dsh-ide-kit-tree-dir-wrap{display:flex;align-items:center;min-width:0}',
      '.dsh-ide-kit-tree-dir-wrap:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-ide-kit-tree-dir-wrap .dsh-ide-kit-tree-row{flex:1;min-width:0}',
      '.dsh-ide-kit-tree-dir-wrap .dsh-ide-kit-tree-row:hover{background:transparent}',
      '.dsh-ide-kit-tree-add{flex:none;opacity:0;border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:14px;line-height:1;padding:2px 6px;margin-right:4px;border-radius:4px}',
      '.dsh-ide-kit-tree-dir-wrap:hover .dsh-ide-kit-tree-add,.dsh-ide-kit-tree-add:focus-visible{opacity:1}',
      '.dsh-ide-kit-tree-add:hover{background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-brand-primary)}',
      '.dsh-ide-kit-empty-create{margin-top:8px}',
      '.dsh-ide-kit-diff-view{flex:1;min-height:0;display:flex;flex-direction:column}',
      '.dsh-ide-kit-diff-bar{display:flex;align-items:center;gap:8px;padding:5px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}',
      '.dsh-ide-kit-diff-title{flex:1;min-width:0;font-size:11px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-ide-kit-diff-body{flex:1;min-height:0;overflow:auto;padding:6px 0}',
      '.dsh-ide-kit-diff-host{height:100%}',
      '.dsh-ide-kit-diff-lines{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.55}',
      '.dsh-ide-kit-diff-line{white-space:pre;padding:0 14px;min-width:max-content}',
      '.dsh-ide-kit-diff-add{color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-code-diff-added)}',
      '.dsh-ide-kit-diff-del{color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-code-diff-deleted)}',
      '.dsh-ide-kit-diff-hunk{color:var(--dsw-alias-brand-primary);padding-top:4px;padding-bottom:2px}',
      '.dsh-ide-kit-diff-meta{color:var(--dsw-alias-label-secondary)}',
      '.dsh-ide-kit-diff-ctx{color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-search-box{display:flex;gap:4px;padding:0 8px 5px}',
      '.dsh-ide-kit-search-include{display:flex;padding:0 8px 6px}',
      '.dsh-ide-kit-search-input{flex:1;min-width:0;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:5px;padding:4px 7px;font:inherit;font-size:11px;outline:none}',
      '.dsh-ide-kit-search-input:focus,.dsh-ide-kit-textarea:focus,.dsh-ide-kit-input:focus{border-color:var(--dsw-alias-brand-primary)}',
      '.dsh-ide-kit-search-results{flex:1;min-height:0;overflow:auto;padding:2px 0 8px}',
      '.dsh-ide-kit-result-row{display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;border:0;background:transparent;color:var(--dsw-alias-label-primary);text-align:left;padding:4px 10px;font:inherit;font-size:12px;cursor:pointer}',
      '.dsh-ide-kit-result-row:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-ide-kit-result-path{width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:11px}',
      '.dsh-ide-kit-result-match .dsh-ide-kit-result-path{color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-result-snippet{width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}',
      '.dsh-ide-kit-git{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base)}',
      // The three views split the header evenly, so every tab has the same hit area.
      '.dsh-ide-kit-git-head{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));align-items:stretch;height:32px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);flex:none}',
      '.dsh-ide-kit-git-tab{width:100%;min-width:0;border:0;background:transparent;color:var(--dsw-alias-label-secondary);padding:0 4px;height:100%;font:inherit;font-size:12px;cursor:pointer;border-bottom:2px solid transparent;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dsh-ide-kit-git-tab:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-git-tab-active{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:600}',
      '.dsh-ide-kit-git-list{flex:1;min-height:0;overflow:auto;padding:4px 0}',
      '.dsh-ide-kit-group{margin-bottom:2px}',
      '.dsh-ide-kit-group-head{display:flex;align-items:center;gap:5px;padding:6px 10px 2px}',
      '.dsh-ide-kit-group-title{font-size:11px;font-weight:600;letter-spacing:.03em;color:var(--dsw-alias-label-secondary)}',
      '.dsh-ide-kit-group-count{font-size:10px;color:var(--dsw-alias-label-secondary);opacity:.7}',
      '.dsh-ide-kit-link{margin-left:auto;border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:11px;cursor:pointer;padding:0}',
      '.dsh-ide-kit-link:disabled{opacity:.45;cursor:not-allowed}',
      '.dsh-ide-kit-row{display:flex;align-items:center;min-width:0;padding:0 4px 0 0}',
      '.dsh-ide-kit-row:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-ide-kit-row-active{background:var(--dsw-alias-bg-layer-2);box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary)}',
      '.dsh-ide-kit-row-main{flex:1;min-width:0;display:flex;align-items:center;gap:7px;border:0;background:transparent;color:var(--dsw-alias-label-primary);text-align:left;padding:4px 4px 4px 10px;font:inherit;font-size:12px;cursor:pointer;min-height:24px}',
      '.dsh-ide-kit-row-dot{width:5px;height:5px;border-radius:50%;flex:none;background:var(--dsw-alias-label-secondary)}',
      '.dsh-ide-kit-row-dot-staged{background:var(--dsw-alias-state-success-primary)}',
      '.dsh-ide-kit-row-dot-unstaged{background:var(--dsw-alias-state-warn-primary)}',
      '.dsh-ide-kit-row-dot-untracked{background:var(--dsw-alias-brand-primary)}',
      '.dsh-ide-kit-row-dot-conflicts{background:var(--dsw-alias-state-error-primary)}',
      '.dsh-ide-kit-row-path{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}',
      '.dsh-ide-kit-row-action{flex:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:14px;line-height:1;padding:2px 5px;border-radius:4px}',
      '.dsh-ide-kit-row-action:hover:not(:disabled){background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-row-action:disabled{opacity:.4;cursor:not-allowed}',
      '.dsh-ide-kit-commit-row{display:flex;flex-direction:column;gap:2px;width:100%;border:0;background:transparent;color:var(--dsw-alias-label-primary);text-align:left;padding:6px 10px;font:inherit;cursor:pointer}',
      '.dsh-ide-kit-commit-row:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-ide-kit-commit-subject{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-ide-kit-commit-meta{font-size:11px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-ide-kit-commit-box{border-bottom:1px solid var(--dsw-alias-border-l1);padding:8px;display:flex;flex-direction:column;gap:6px;flex:none}',
      '.dsh-ide-kit-textarea{width:100%;min-height:56px;resize:vertical;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:6px 8px;font:inherit;font-size:12px;outline:none}',
      '.dsh-ide-kit-commit-actions{display:flex;align-items:center;gap:8px}',
      '.dsh-ide-kit-hint{margin-right:auto;font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.dsh-ide-kit-branch-create{display:flex;gap:6px}',
      '.dsh-ide-kit-branch-create .dsh-ide-kit-input{flex:1;min-width:0;max-width:none}',
      '.dsh-ide-kit-merge-panel{display:flex;flex-direction:column;gap:8px;padding:10px}',
      '.dsh-ide-kit-merge-box{display:flex;flex-direction:column;gap:8px}',
      '.dsh-ide-kit-merge-label{font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.dsh-ide-kit-merge-current{display:flex;align-items:center;gap:5px;font-size:12px;color:var(--dsw-alias-label-primary)}',
      '.dsh-ide-kit-merge-banner{display:flex;align-items:center;gap:6px;padding:6px 8px;border-radius:6px;font-size:12px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1)}',
      '.dsh-ide-kit-merge-banner-warn{color:var(--dsw-alias-state-warn-primary)}',
      '.dsh-ide-kit-merge-conflicts{display:flex;flex-direction:column;gap:3px}',
      '.dsh-ide-kit-merge-conflict-row{display:flex;align-items:center;gap:6px;border:0;background:transparent;color:var(--dsw-alias-label-primary);text-align:left;padding:4px 6px;font:inherit;font-size:12px;cursor:pointer;border-radius:5px}',
      '.dsh-ide-kit-merge-conflict-row:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-ide-kit-merge-actions{display:flex;gap:8px}',
      '.dsh-ide-kit-merge-hint{font-size:11px;color:var(--dsw-alias-label-secondary);line-height:1.5}',
      '.dsh-ide-kit-merge-result{display:flex;align-items:center;gap:5px;padding:6px 8px;border-radius:6px;font-size:12px;color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-bg-layer-1)}',
      '.dsh-ide-kit-input{background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:4px 8px;font:inherit;font-size:12px;outline:none}',
      '.dsh-ide-kit-statusbar{height:24px;flex:none;display:flex;align-items:center;gap:12px;padding:0 10px;border-top:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:11px;overflow:hidden;white-space:nowrap}',
      '.dsh-ide-kit-status-item{overflow:hidden;text-overflow:ellipsis;flex:none}',
      '.dsh-ide-kit-status-branch{color:var(--dsw-alias-brand-primary)}',
      '.dsh-ide-kit-status-path{flex:1;min-width:0}',
      '.dsh-ide-kit-status-spacer{flex:1}',
      '.dsh-ide-kit-open-btn{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-radius:6px;padding:3px 8px;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}',
      '.dsh-ide-kit-open-btn:hover{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}',
      '.dsh-ide-kit-panel-compact .dsh-ide-kit-header{height:38px;gap:6px}',
      '.dsh-ide-kit-panel-compact .dsh-ide-kit-status-path{display:none}',
      '.dsh-ide-kit-panel-compact .dsh-ide-kit-center-empty{padding:20px}',
    ].join('\n')

    const TAB_ID = 'dsh-ide-kit'
    const TAB_KIND = 'dsh-ide-kit'

    function apply(ctx) {
      function layoutOf() {
        return typeof ctx.get === 'function' ? ctx.get('layout') : ctx.layout
      }

      function backToConversation() {
        const layout = layoutOf()
        if (layout && typeof layout.selectPanel === 'function') layout.selectPanel('conversation')
      }

      function openInMain() {
        const layout = layoutOf()
        if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(TAB_ID)
      }

      function OpenButton() {
        return h('button', {
          type: 'button',
          className: 'dsh-ide-kit-open-btn',
          title: '打开 IDE 面板',
          'aria-label': '打开 IDE 面板',
          onClick: openInMain,
        }, 'IDE')
      }

      /** Guide card glyph for the right Sidebar's start page. */
      function GuideIcon(iconProps) {
        const size = iconProps && iconProps.size ? iconProps.size : 20
        return h('svg', {
          width: size,
          height: size,
          viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6,
          strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
          className: iconProps ? iconProps.className : undefined,
        },
          h('path', { d: 'M8 6 3 12l5 6' }),
          h('path', { d: 'm16 6 5 6-5 6' }),
          h('path', { d: 'M14 4 10 20' }),
        )
      }

      /** The right-Sidebar tab body: the same panel, compacted for the docked column. */
      function IdeTabBody(tabProps) {
        const info = typeof tabProps.useTabInfo === 'function' ? tabProps.useTabInfo() : null
        const actions = info && info.tab ? info.tab.actions : null
        return h(IdePanel, Object.assign({}, tabProps, {
          compact: true,
          sessionId: tabProps.sessionId,
          onBack: actions && typeof actions.close === 'function' ? function () { actions.close() } : undefined,
          onOpenMain: openInMain,
        }))
      }

      // The right Sidebar's own registry owns the tab type; its guide page then
      // lists the entry card beside the shipped ones. The registry is declared
      // in this plugin's `inject`, so Cordis activates the plugin only once the
      // right Sidebar is up — a cold start must not fall back to another entry.
      const registry = ctx.sidebarRightTabs
      let docked = false
      if (registry && typeof registry.register === 'function') {
        const definition = {
          id: TAB_ID,
          kind: TAB_KIND,
          priority: 'extension',
          title: function () { return 'IDE' },
          guide: [{
            id: 'open',
            order: 40,
            title: function () { return 'IDE' },
            description: function () { return '浏览与编辑工作区文件，查看变更、提交与合并' },
            icon: GuideIcon,
          }],
        }
        let disposeType
        try {
          // The registry's own disposer lives as long as the effect that holds it.
          const registerType = function () { return registry.register(definition) }
          disposeType = typeof ctx.effect === 'function'
            ? ctx.effect(registerType, 'dsh-ide: sidebar type')
            : registerType()
          ctx.slots.inject('sidebar.right.pane.tab', function () {
            return ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, IdeTabBody)
          })
          docked = true
        } catch (caught) {
          if (typeof disposeType === 'function') disposeType()
          docked = false
        }
      }

      if (!docked) {
        // The registry refused the type: keep the panel reachable from the left
        // panel list and a session header button.
        ctx.slots.inject('sidebar.panellist', function () {
          return ctx.slots.register({ name: 'sidebar.panellist', id: TAB_ID, label: 'IDE 面板', order: 5 }, function SidebarIcon(props) {
            return h('svg', {
              width: props && props.size ? props.size : 16,
              height: props && props.size ? props.size : 16,
              viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
              strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
            },
              h('path', { d: 'M8 6 3 12l5 6' }),
              h('path', { d: 'm16 6 5 6-5 6' }),
              h('path', { d: 'M14 4 10 20' }),
            )
          })
        })

        ctx.slots.inject('conversation.session.header.actions', function () {
          return ctx.slots.register({
            name: 'conversation.session.header.actions',
            id: 'dsh-ide-kit-open',
            label: 'IDE',
            order: 50,
          }, OpenButton)
        })
      }

      ctx.slots.inject('main', function () {
        return ctx.slots.register({ name: 'main', key: TAB_ID }, function (slotProps) {
          return h(IdePanel, Object.assign({}, slotProps, { onBack: backToConversation }))
        })
      })
    }

    return { inject: ['slots', 'sidebarRightTabs'], apply: apply }
  },
})
