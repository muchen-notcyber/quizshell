// CSS 括号平衡校验：去注释/字符串后数 {}，须 =0 且中途无负
const fs = require('fs');
let s = fs.readFileSync(process.argv[2] || 'style.css', 'utf8');
s = s.replace(/\/\*[\s\S]*?\*\//g, '');
s = s.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '');
let bal = 0, min = 0, line = 1, firstNeg = null;
for (const ch of s) {
  if (ch === '\n') line++;
  if (ch === '{') bal++;
  if (ch === '}') { bal--; if (bal < 0 && !firstNeg) firstNeg = line; if (bal < min) min = bal; }
}
console.log('balance =', bal, '| min =', min, firstNeg ? ('| first negative at line ' + firstNeg) : '');
process.exit(bal === 0 && min >= 0 ? 0 : 1);
