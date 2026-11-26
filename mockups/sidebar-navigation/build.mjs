import {mkdir,copyFile} from 'node:fs/promises';

const output=new URL('./dist/',import.meta.url);
await mkdir(output,{recursive:true});
for (const filename of ['index.html','app.js','data.js','style.css','favicon.svg']) {
  await copyFile(new URL(filename,import.meta.url),new URL(filename,output));
}
console.log('Built sidebar navigation mockup in dist/.');
