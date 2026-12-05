const { version } = require('../package.json');

// Shadow uses SemVer prereleases and a dated, alphabetic build batch.
const integer = '(0|[1-9]\\d*)';
const pattern = new RegExp('^' + [integer, integer, integer].join('\\.') +
  '(?:-(alpha|beta|rc)\\.([1-9]\\d*))?\\+(\\d{4})(\\d{2})(\\d{2})\\.([a-z]+)$');
function parseVersion(value) {
  const match = pattern.exec(value);
  if (!match) throw Error('Shadow 版本须使用 X.Y.Z[-alpha.N|-beta.N|-rc.N]+YYYYMMDD.批次字母');
  const [,major,minor,patch,phase,sequence,year,month,day,batch] = match;
  const date = [year,month,day].join('-');
  const timestamp = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0,10) !== date)
    throw Error('Shadow 构建日期无效');
  return { version:value, core:[major,minor,patch].join('.'), phase:phase || 'release', sequence, date, batch };
}
module.exports = { ...parseVersion(version), parseVersion };
