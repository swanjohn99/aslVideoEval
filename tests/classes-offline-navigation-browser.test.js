import {launchBrowser} from '../scripts/browser-launch.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

test('ordinary Classes reload recovers from redirected cache, preserves offline shell and honors sign-in redirects', {timeout:60000}, async t=>{
  const cacheName='clipresponse-classes2-shell-browser-test';
  const template=await readFile(new URL('../scripts/classes-offline-sw-template.js',import.meta.url),'utf8');
  const script=template.replace('__CLASSES_CACHE__',JSON.stringify(cacheName)).replace('__CLASSES_ASSETS__','[]');
  let visits=0,authenticated=true;
  const server=createServer((req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    res.setHeader('Cache-Control','no-store');
    if(path==='/classes-offline-sw.js'){
      res.setHeader('Content-Type','application/javascript');
      return res.end(script);
    }
    if(path==='/redirect'||(path==='/classes'&&!authenticated)){
      res.writeHead(302,{Location:'/login'});return res.end();
    }
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.setHeader('X-ClipResponse-Release','release-a');
    if(path==='/classes'){visits++;return res.end('<!doctype html><title>Classes</title><h1>Classes</h1>');}
    if(path==='/login')return res.end('<!doctype html><title>Sign in</title><h1>Sign in</h1>');
    res.writeHead(404);res.end('Not found');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await launchBrowser(chromium);t.after(()=>browser.close());
  const context=await browser.newContext();
  const page=await context.newPage();
  await page.goto(origin+'/classes');
  await page.evaluate(async()=>{
    await navigator.serviceWorker.register('/classes-offline-sw.js',{scope:'/classes'});
    await navigator.serviceWorker.ready;
    if(!navigator.serviceWorker.controller)await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
  });
  const before=visits;
  await page.reload();assert.equal(await page.title(),'Classes');assert.ok(visits>before,'ordinary reload contacts the network');
  await context.setOffline(true);
  await page.reload();assert.equal(await page.title(),'Classes');
  await context.setOffline(false);
  await page.evaluate(async name=>{
    const redirected=await fetch('/redirect');
    if(!redirected.redirected)throw Error('Test did not receive a followed redirect');
    await (await caches.open(name)).put('/classes',redirected);
  },cacheName);
  // A fresh ordinary navigation would previously return the followed login response.
  await page.goto(origin+'/classes?view=teaching');assert.equal(await page.title(),'Classes');
  await page.reload();assert.equal(await page.title(),'Classes');
  await context.setOffline(true);
  const unavailable=await page.reload();assert.equal(unavailable.status(),503);
  assert.equal(await page.title(),'Classes temporarily unavailable');
  await context.setOffline(false);
  authenticated=false;
  await page.reload();assert.equal(new URL(page.url()).pathname,'/login');
  assert.equal(await page.title(),'Sign in');
});
