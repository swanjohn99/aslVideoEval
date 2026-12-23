import test from 'node:test';
import assert from 'node:assert/strict';

test('Supplied rows retain order, stable selection identity and capability lifetime', async () => {
  const {authoringInstructionRows} = await import('../../web/studio-authoring-instructions.js');
  const items = [
    {id:'z',rich_text:[{type:'p',children:[{type:'text',text:' <b>Safe</b>  preview '}]}]},
    {id:'a',asset_id:'asset'},
    {id:'b',asset_id:'asset',body:'Caption'},
    {id:'c',body:'x'.repeat(181)}
  ];
  const instructions = authoringInstructionRows(items);
  assert.deepEqual(instructions,[
    {id:'z',label:'Text instruction 1',preview:'<b>Safe</b> preview'},
    {id:'a',label:'Video instruction 2',preview:''},
    {id:'b',label:'Video instruction 3',preview:'Caption'},
    {id:'c',label:'Text instruction 4',preview:'x'.repeat(179)+'…'}
  ]);
  assert.deepEqual(authoringInstructionRows([]), []);
});
