// ==========================================================================
// 题库导入器别名与题型归一化单元测试 (Node.js 内置 test runner)
// 运行命令: node --test tests/importer_alias.test.js
// ==========================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

global.window = {};
global.TextDecoder = TextDecoder;
global.TextEncoder = TextEncoder;

// 载入 shell_importer.js
const importerCode = fs.readFileSync(path.join(__dirname, '..', 'shell_importer.js'), 'utf-8');
eval(importerCode);
const Importer = global.window.ShellImporter;

test('ShellImporter 实例已挂载', () => {
  assert.ok(Importer, 'ShellImporter 应该挂载在 global.window');
  assert.equal(typeof Importer.normalizeBank, 'function');
});

test('字段别名与单选题、判断题归一化', () => {
  const mockBankJson = {
    name: '轮机测试题库',
    questions: [
      {
        题干: '四冲程柴油机曲轴旋转两周，各缸完成一个工作循环。',
        选项: ['A. 正确', 'B. 错误'],
        答案: 'A',
        解析: '四冲程柴油机基础原理。'
      },
      {
        stem: 'What is the main function of the camshaft?',
        choices: [
          { key: 'A', text: 'To drive the fuel injection pump and valves' },
          { key: 'B', text: 'To lubricate the piston' },
          { key: 'C', text: 'To cool the cylinder liner' }
        ],
        correctAnswer: 'A',
        explanation: 'Camshaft controls timing.'
      }
    ]
  };

  const result = Importer.normalizeBank(mockBankJson, '轮机测试题库');

  assert.equal(result.name, '轮机测试题库');
  assert.equal(result.questions.length, 2);

  // 第一题自动识别为判断题
  const q1 = result.questions[0];
  assert.equal(q1.type, 'judge');
  assert.equal(q1.answer, 'A');
  assert.match(q1.question, /四冲程柴油机/);

  // 第二题单选题
  const q2 = result.questions[1];
  assert.equal(q2.type, 'single');
  assert.equal(q2.answer, 'A');
  assert.equal(q2.options.length, 3);
});

test('多选答案格式归一化 (A,B,D / AC / 连续字母)', () => {
  const mockBankJson = {
    title: '多选题库',
    questions: [
      {
        question: '柴油机配气机构包括哪些？',
        type: 'multiple',
        options: ['A. 气阀', 'B. 摇臂', 'C. 气缸盖', 'D. 凸轮轴'],
        answer: 'A,B,D'
      },
      {
        question: '哪些是活塞组件？',
        type: '多选题',
        options: ['A. 活塞头', 'B. 活塞环', 'C. 活塞销', 'D. 喷油器'],
        answer: 'ABC'
      }
    ]
  };

  const result = Importer.normalizeBank(mockBankJson, '多选题库');

  assert.equal(result.questions.length, 2);
  assert.deepEqual(result.questions[0].answer, ['A', 'B', 'D']);
  assert.deepEqual(result.questions[1].answer, ['A', 'B', 'C']);
});
