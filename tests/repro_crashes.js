const fs = require('fs');
const vm = require('vm');

const mockElement = () => ({
  dataset: {},
  style: { setProperty: () => {}, display: '' },
  classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
  setAttribute: () => {},
  getAttribute: () => null,
  addEventListener: () => {},
  querySelector: () => null,
  querySelectorAll: () => []
});

const sandbox = {
  window: {
    addEventListener: () => {}
  },
  document: {
    documentElement: mockElement(),
    getElementById: () => mockElement(),
    querySelector: () => mockElement(),
    querySelectorAll: () => [],
    addEventListener: () => {},
    body: mockElement()
  },
  navigator: {},
  safeStorage: {
    get: () => null,
    getJSON: () => null,
    set: () => {},
    remove: () => {}
  },
  console: console,
  setInterval: () => {},
  clearInterval: () => {},
  setTimeout: () => {},
  clearTimeout: () => {}
};
sandbox.window = sandbox;
sandbox.addEventListener = () => {};

const builtin = fs.readFileSync('builtin_bank.js', 'utf-8');
const appJs = fs.readFileSync('app.js', 'utf-8');

vm.createContext(sandbox);
vm.runInContext(builtin, sandbox);
vm.runInContext(appJs, sandbox);

const app = new sandbox.QuizApp();

console.log('Testing filterMode = wrong...');
try {
  app.getCurrentBankAnswers()['sy_1'] = { answered: true, isCorrect: false };
  app.setFilter('wrong');
  console.log('Filter wrong passed!');
} catch (e) {
  console.error('Filter wrong crashed:', e);
}
