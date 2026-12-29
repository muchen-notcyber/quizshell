// [分片→app.js] 按模块装配实例方法，保留插件调用约定｜只改分片；改完 npm run build:app
const QuizFeatures = (() => {
  const modules = new Map();
  const owners = new Map();
  function define(feature, contract = {}) {
    const name = feature.name;
    if (!name || modules.has(name)) throw new Error('重复或缺失模块名 ' + name);
    const methods = Object.getOwnPropertyDescriptors(feature.prototype);
    delete methods.constructor;
    for (const key of Object.keys(methods)) {
      if (owners.has(key)) throw new Error(name + '.' + key + ' 与 ' + owners.get(key) + ' 冲突');
    }
    for (const key of Object.keys(methods)) owners.set(key, name);
    const statics = Object.getOwnPropertyDescriptors(feature);
    for (const key of ['name', 'length', 'prototype']) delete statics[key];
    const keys = value => value ? value.trim().split(/\s+/) : [];
    const ports = Object.freeze({
      elements: Object.freeze(keys(contract.elements)),
      inputs: Object.freeze(keys(contract.inputs)),
      published: Object.freeze(keys(contract.published)),
      state: Object.freeze([...keys(contract.inputs), ...keys(contract.state)]),
      services: Object.freeze(keys(contract.services)),
      statics: Object.freeze(keys(contract.statics))
    });
    for (const key of ports.published) {
      if (!ports.state.includes(key)) throw new Error(name + ' 未声明要发布的字段 ' + key);
    }
    modules.set(name, { name, feature, methods, statics, ports });
  }
  function lookup(name) {
    const record = modules.get(name);
    if (!record) throw new Error('未知模块 ' + name);
    return record;
  }

  // 模块只接收声明的字段。独立运行时默认使用自己的状态和静态成员。
  function link(target, key, source) {
    Object.defineProperty(target, key, {
      configurable: true,
      get() { return source[key]; },
      set(value) { source[key] = value; }
    });
  }

  function create(name, { state = {}, services = {}, statics } = {}) {
    const { feature, ports } = lookup(name);
    const unit = new feature();
    for (const key of ports.state) {
      if (key === 'dom' && ports.elements.length) {
        // 节点本身仍属于文档。仅投影本模块声明的引用，兼容换题时替换节点。
        const view = Object.create(null);
        for (const id of ports.elements) {
          Object.defineProperty(view, id, {
            enumerable: true,
            get() { return state.dom[id]; },
            set(value) { state.dom[id] = value; }
          });
        }
        Object.defineProperty(unit, 'dom', { get: () => state.dom ? view : state.dom });
      } else {
        if (ports.inputs.includes(key)) {
          Object.defineProperty(unit, key, { get: () => state[key] });
        } else {
          link(unit, key, state);
        }
      }
    }
    for (const key of ports.services) link(unit, key, services);
    if (ports.statics.length) {
      const api = Object.create(null);
      const provider = statics || feature;
      for (const key of ports.statics) {
        Object.defineProperty(api, key, {
          get() {
            const value = provider[key];
            return typeof value === 'function' ? value.bind(provider) : value;
          }
        });
      }
      Object.defineProperty(unit, '$static', { value: api });
    }
    return unit;
  }

  // 每次启动分配独立存储。已有领域沿用原有分组，其他字段按使用模块划分。
  const stores = new WeakMap();
  function mount(host) {
    if (stores.has(host)) return;
    const fields = new Map();
    const published = new Map();
    for (const { name, ports } of modules.values()) {
      for (const key of ports.published) {
        if (published.has(key)) throw new Error('重复发布字段 ' + key);
        published.set(key, name);
      }
    }
    for (const { name, ports } of modules.values()) {
      for (const key of ports.state) {
        const group = published.get(key) || name;
        if (fields.has(key) && fields.get(key) !== group && !QuizStateStore.domainOf(key)) {
          throw new Error(name + ' 使用了未发布的跨模块字段 ' + key);
        }
        fields.set(key, group);
      }
    }
    const records = new Map();
    const sources = new Map();
    for (const [key, group] of fields) {
      const domain = QuizStateStore.domainOf(key);
      if (domain) {
        sources.set(key, host.stateStore[domain]);
        continue;
      }
      if (!records.has(group)) records.set(group, Object.create(null));
      const record = records.get(group);
      sources.set(key, record);
      // 旧插件可以继续在原实例上读写，预览子实例的赋值不回写主实例。
      Object.defineProperty(host, key, {
        configurable: true,
        get() { return record[key]; },
        set(value) {
          if (this === host) record[key] = value;
          else Object.defineProperty(this, key, { value, configurable: true, enumerable: true, writable: true });
        }
      });
    }
    stores.set(host, sources);
  }

  // 只有兼容层持有宿主。跨模块调用按需解析，插件启动后替换方法仍会生效。
  function connect(entry, host, App, routes) {
    const { name, ports, methods } = entry;
    const state = Object.create(null);
    const services = Object.create(null);
    const sources = stores.get(host);
    for (const key of ports.state) link(state, key, sources?.get(key) || host);
    const adapters = {
      $hasOverlay: opts => OverlayStack.hasOpen(host, opts),
      $back: () => OverlayStack.handleBack(host),
      $transition: (...args) => window.AbyssUI?.transitionTheme?.(host, ...args),
      $preview: () => {
        const shadow = Object.create(host);
        if (host.stateStore) QuizStateStore.attach(shadow, host.stateStore);
        return shadow;
      }
    };
    const unit = create(name, { state, services, statics: App });
    function addService(target, key) {
      if (Object.prototype.hasOwnProperty.call(adapters, key)) {
        target[key] = adapters[key];
        return;
      }
      let previous, bound;
      Object.defineProperty(target, key, {
        configurable: true,
        get() {
          const fn = host[key];
          // 同一模块的内部调用保留本模块接收者，仅在插件覆盖后经过兼容入口。
          const route = routes.get(key);
          if (route && fn === route.bridge) {
            if (target === unit) return methods[key].value;
            if (previous !== fn) {
              previous = fn;
              bound = (...args) => route.invoke(host, args);
            }
            return bound;
          }
          if (typeof fn !== 'function') return fn;
          if (previous !== fn) {
            previous = fn;
            bound = (...args) => {
              if (key === 'emit' || key === 'runHook' || key === 'finishPracticeAnswer') {
                for (const arg of args) {
                  if (arg && arg.app === unit) arg.app = host;
                }
              }
              return fn.apply(host, args);
            };
          }
          return bound;
        },
        set(value) { host[key] = value; }
      });
    }
    for (const key of ports.services) addService(services, key);
    for (const key of Object.keys(methods)) addService(unit, key);
    return unit;
  }

  function install(App, names = modules.keys()) {
    const routes = new Map();
    const instance = Object.create(null);
    const shared = Object.create(null);
    function collect(target, pending, descriptors) {
      for (const key of Object.keys(descriptors)) {
        if (key in target || key in pending) throw new Error('禁止覆盖已有成员 ' + key);
        pending[key] = descriptors[key];
      }
    }
    for (const name of names) {
      const entry = lookup(name);
      const units = new WeakMap();
      const bridges = Object.create(null);
      for (const [key, descriptor] of Object.entries(entry.methods)) {
        const original = descriptor.value;
        function invoke(host, args) {
          let unit = units.get(host);
          if (!unit) {
            unit = connect(entry, host, App, routes);
            units.set(host, unit);
          }
          return original.apply(unit, args);
        }
        const bridge = { [key](...args) { return invoke(this, args); } }[key];
        routes.set(key, { bridge, invoke });
        Object.defineProperty(bridge, 'length', { value: original.length });
        bridges[key] = { ...descriptor, value: bridge };
      }
      collect(App.prototype, instance, bridges);
      collect(App, shared, entry.statics);
    }
    Object.defineProperties(App.prototype, instance);
    Object.defineProperties(App, shared);
  }
  return Object.freeze({
    define, create, install, mount, ownerOf: key => owners.get(key),
    contract: name => lookup(name).ports, names: () => [...modules.keys()]
  });
})();
