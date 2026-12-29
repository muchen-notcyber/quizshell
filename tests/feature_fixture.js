'use strict';
const fs = require('node:fs');
const path = require('node:path');
const registry = fs.readFileSync(path.join(__dirname, '../src/app/07_10_features.js'), 'utf8');

// Run the production composition path with only the features under test.
module.exports = (...sources) => [
  '(() => {', registry, 'class QuizApp {}', ...sources,
  'QuizFeatures.install(QuizApp); return QuizApp;', '})()'
].join('\n');
