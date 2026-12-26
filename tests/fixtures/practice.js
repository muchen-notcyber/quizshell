'use strict';

// Same question IDs in every bank, fixed seed and a 60/20/20 objective mix.
function practiceBank(id = 'a', count = 10, variant = 'basic', seed = 1212) {
  const questions = [];
  let state = seed;
  for (let i = 0; i < count; i++) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const type = ['single', 'multiple', 'judge', 'single', 'single'][i % 5];
    const keys = type === 'judge' ? ['A','B'] : ['A','B','C','D'];
    const q = {
      id: 'q' + i, chapterId: 'chapter', type,
      question: '第 ' + (i + 1) + ' 题 · 选择符合条件的图形（' + state % 997 + '）',
      options: keys.map((key, j) => ({ key, text: (type === 'judge' ? ['正确','错误'] : ['圆形','方形','三角形','菱形'])[j] })),
      answer: type === 'multiple' ? ['A','C'] : type === 'judge' ? 'False' : id === 'b' ? 'B' : 'A',
      analysis: '合成样本，用于核对选项与答案的对应关系。'
    };
    if (variant === 'images' || (variant === 'basic' && i === 5)) {
      // Embedded PNG keeps this fixture independent of the network and local images.
      const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      q.question = 'Which figure is shown in the illustration? '.repeat(4) + '<img src="' + image + '">';
      q.translation = '图中显示的是哪一种图形？';
      q.optionTranslations = { A:'圆形', B:'方形', C:'三角形', D:'菱形' };
      if (type !== 'judge') q.options.forEach((o,j) => { o.text = ['Circle','Square','Triangle','Diamond'][j]; });
    }
    if (variant === 'basic') {
      if (i === 6) q.question += '<img src="images/missing-fixture.png">';
      if (i === 7) Object.assign(q, { type:'blank', question:'一加一等于____。', answer:'二', options:[] });
      if (i === 8) Object.assign(q, { type:'essay', question:'举出一种图形。', answer:'圆形', options:[] });
      if (i === 9) q.question = 'Which of these words describes a circle?';
    }
    questions.push(q);
  }
  if (variant === 'revised') {
    questions[0].answer = 'D';
    questions[1].id = 'renumbered';
    questions[1].options.reverse();
  }
  return { id, isEnglish: variant === 'images', name:'合成练习题库 · ' + id, chapters:[{id:'chapter',title:'基础'}], questions };
}

if (typeof module !== 'undefined') module.exports = { practiceBank };
