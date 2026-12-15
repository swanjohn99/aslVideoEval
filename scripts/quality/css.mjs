import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import stylelint from 'stylelint';
import {runMarkup} from './html.mjs';
const config=JSON.parse(readFileSync(new URL('../../config/quality/css.json',import.meta.url)));
export async function scanCss(source) {
  const result=await stylelint.lint({code:source,config,ignoreDisables:true});
  return result.results.flatMap(r=>r.warnings.map(m=>({rule:m.rule,message:m.text,line:m.line,column:m.column})));
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {await runMarkup(scanCss,'.css');} catch(error) {console.error('CSS scanner failed:',error);process.exitCode=2;}
}
