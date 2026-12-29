// 在同一帧、同一 DOM 上切换基线样式，避开随机背景和系统时间对截图的影响。
'use strict';
const fs = require('node:fs');
const path = require('node:path');

function readBaseline(root) {
  return ['style', 'ui_refine_style'].map(folder => {
    const dir = path.resolve(root, 'src', folder);
    const files = fs.readdirSync(dir).filter(name => name.endsWith('.css')).sort();
    if (!files.length) throw new Error('没有找到基线样式分片 ' + dir);
    return files.map(name => fs.readFileSync(path.join(dir, name), 'utf8')).join('');
  });
}

function compareStyles(baseline, candidate) {
  const props = ['display', 'visibility', 'position', 'width', 'height', 'margin', 'padding',
    'gap', 'gridTemplateColumns', 'flexDirection', 'alignItems', 'overflow', 'color',
    'backgroundColor', 'fontSize', 'fontWeight', 'lineHeight', 'textAlign', 'borderRadius',
    'borderWidth', 'borderColor', 'borderStyle', 'boxShadow', 'whiteSpace',
    'backgroundImage', 'outline', 'transitionProperty', 'transitionDuration',
    'transitionTimingFunction', 'transitionDelay', 'animationName', 'animationDuration'];
  const links = ['style.css', 'ui_refine.css'].map(name =>
    Array.from(document.querySelectorAll('link[rel="stylesheet"]')).find(el => new URL(el.href).pathname.endsWith('/' + name)));
  if (!links.every(link => link && link.sheet)) throw new Error('缺少页面样式表');
  const elements = Array.from(document.querySelectorAll('body *'));
  const snapshot = () => {
    // 先完成整页样式计算，避免前几个元素的读操作触发滚动条宽度变化。
    document.body.getBoundingClientRect();
    return elements.map(el => {
      const rect = el.getBoundingClientRect();
      if (!rect.width && !rect.height) return [];
      const cs = getComputedStyle(el);
      return props.map(p => cs[p]).concat([rect.x,rect.y,rect.width,rect.height]);
    });
  };
  const inserted = [];
  const disabled = links.map(link => link.sheet.disabled);
  try {
    // 对两版采用相同的样式表插入顺序和布局刷新时机，避免浏览器缓存 auto 外边距的旧计算值。
    links.forEach((link, i) => {
      const style = document.createElement('style');
      style.textContent = baseline[i];
      link.after(style);
      inserted.push(style);
      link.sheet.disabled = true;
    });
    const prior = snapshot();
    inserted.forEach((style, i) => { style.textContent = candidate[i]; });
    const current = snapshot();
    const changes = [];
    const fields = props.concat(['x','y','rectWidth','rectHeight']);
    elements.forEach((el,i) => {
      const keys = fields.filter((name,k) => current[i][k] !== prior[i][k]);
      if (keys.length) changes.push([el.id || el.className?.baseVal || String(el.className) || el.tagName,
        keys.map(name => [name, prior[i][fields.indexOf(name)], current[i][fields.indexOf(name)]])]);
    });
    return { visible: current.filter(row => row.length).length, changes };
  } finally {
    inserted.forEach(style => style.remove());
    links.forEach((link,i) => { link.sheet.disabled = disabled[i]; });
  }
}

module.exports = { readBaseline, compareStyles };
