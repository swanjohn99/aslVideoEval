import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {cp,mkdtemp,realpath,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright';
import {launchBrowser} from '../../scripts/browser-launch.cjs';
import {buildClassesOffline} from '../../scripts/classes-offline-build.mjs';

test('Library compression round trips offline without a Classes worker',{timeout:60000},async t=>{
  const root=await mkdtemp(join(await realpath(tmpdir()),'library-compression-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await cp('web',root,{recursive:true});
  await cp('shared',join(root,'shared'),{recursive:true});
  await writeFile(join(root,'classes.html'),'<!doctype html>');
  await writeFile(join(root,'library.html'),'<!doctype html><script type="module" src="/classes-data/preview-transport.js"></script>');
  await buildClassesOffline(root);
  const server=createServer(async(req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    try{
      const file=await readFile(join(root,path==='/library'?'library.html':path));
      res.setHeader('Content-Type',path==='/library'?'text/html':'text/javascript');
      res.end(file);
    }catch{res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const browser=await launchBrowser(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.goto('http://127.0.0.1:'+server.address().port+'/library');
  await page.evaluate(async()=>{await navigator.serviceWorker.register('/library-offline-sw.js',{scope:'/library'});});
  await page.waitForFunction(()=>navigator.serviceWorker.controller);
  await page.context().setOffline(true);
  const title=await page.evaluate(async()=>{
    const {inWorker}=await import('/classes-data/preview-transport.js');
    const entry={id:'example',revision:1,title:'Offline lesson',library_type:'lesson',tags:[],favorite:false};
    try{
      const bytes=await inWorker({operation:'encodeLibraryEntry',entry});
      return (await inWorker({operation:'decodeLibraryEntry',bytes})).title;
    }catch(error){return error.message;}
  });
  assert.equal(title,'Offline lesson','RED-GREEN: Library compression round trips offline without a Classes worker');
});
