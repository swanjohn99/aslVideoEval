import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {responseFixture} from './helpers/assignment-responses.mjs';
import {handleLms} from '../cloudflare/lms.js';
test('Classes and Studio written responses use real D1; duplicate Classes is blocked',async t=>{
 const apiErrors=[];const f=await responseFixture(t),root=resolve(import.meta.dirname,'../web');
 const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  try{
   if(url.pathname==='/runtime-config.js'){res.setHeader('content-type','text/javascript');res.end("export const mode='cloudflare';export const mediaModulesReady=true;");return;}
   if(url.pathname.startsWith('/api/')){
    const actor=req.headers.cookie?.includes('role=student')?f.student:f.teacher;
    let result;
    if(url.pathname==='/api/auth/status')result=Response.json({user:{id:actor.id,email:actor.id+'@example.test',display_name:actor.id},google_configured:true});
    else{const bytes=[];for await(const chunk of req)bytes.push(chunk);const body=Buffer.concat(bytes);result=await handleLms(new Request('http://127.0.0.1'+req.url,{method:req.method,...(body.length?{body,headers:{'Content-Type':'application/json'}}:{})}),f.env,actor,url.pathname);}
    res.writeHead(result.status,{'content-type':'application/json'});res.end(await result.text());return;
   }
   const path={'/classes':'/cloud-portal.html','/studio':'/index.html'}[url.pathname]||url.pathname;
   const filename=resolve(root,'.'+path);if(!filename.startsWith(root+'/')&&!filename.startsWith(root+'\\'))throw new Error('Invalid path');
   res.setHeader('content-type',extname(filename)==='.js'?'text/javascript':extname(filename)==='.css'?'text/css':'text/html');res.end(await readFile(filename));
  }catch(error){apiErrors.push({path:url.pathname,message:error.message});res.writeHead(error.status||409,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:error.code||'CONFLICT',message:error.message}}));}
 });
 await new Promise(done=>server.listen(0,'127.0.0.1',done));t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
 const browser=await chromium.launch({headless:true,...(process.platform==='win32'&&existsSync('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')?{executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'}:{})});t.after(()=>browser.close());
 const base='http://127.0.0.1:'+server.address().port,context=await browser.newContext();
 const classes=await context.newPage();await classes.goto(base+'/classes');await classes.getByRole('button',{name:'Create class',exact:true}).first().waitFor();
 const duplicate=await context.newPage();await duplicate.goto(base+'/classes');await duplicate.getByText('Classes is already open in another tab.',{exact:false}).waitFor();
 const studentContext=await browser.newContext();await studentContext.addCookies([{name:'role',value:'student',url:base}]);
 const studio=await studentContext.newPage();await studio.goto(base+'/studio?view=participating&assignment='+f.assignment.id);
 const input=studio.getByRole('textbox',{name:'Written response',exact:true});await input.waitFor();await input.fill('Browser written response');
 await studio.getByRole('button',{name:'Submit written response',exact:true}).click();await studio.getByText('Written response submitted.',{exact:true}).waitFor({timeout:60000}).catch(async error=>{throw new Error(error.message+'; writing state: '+await studio.locator('.written-response').innerText()+'; API errors: '+JSON.stringify(apiErrors));});
 await classes.reload();await classes.getByRole('button',{name:'Expand Class',exact:true}).click();await classes.getByRole('button',{name:'Expand Unit',exact:true}).click();
 await classes.getByRole('button',{name:'Create replacement',exact:true}).first().click();
 const child=classes.locator('.ordered-content-group .ordered-content-group').last();await child.waitFor();
 await child.getByRole('button',{name:'Release',exact:true}).click();
 await classes.getByRole('combobox',{name:'Replacement policy',exact:true}).waitFor();
 await classes.getByRole('button',{name:'Confirm release',exact:true}).click();
 await classes.getByText('Assignment released.',{exact:true}).waitFor();
 for(const width of [1360,375,320]){await classes.setViewportSize({width,height:900});assert.equal(await classes.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'Classes replacement layout at '+width);}
 await mkdir(resolve(import.meta.dirname,'../test-results'),{recursive:true});await classes.screenshot({path:resolve(import.meta.dirname,'../test-results/replacement-classes.png'),fullPage:true});
 await classes.setViewportSize({width:1360,height:900});
 const current=(await f.send('GET',f.path,null,f.newcomer)).response_policy.applicable_assignment_id;assert.notEqual(current,f.assignment.id);
 const teacherStudio=await context.newPage();await teacherStudio.goto(base+'/studio?view=teaching&assignment='+f.assignment.id);
 await teacherStudio.getByText('Browser written response',{exact:true}).waitFor();assert.equal(await teacherStudio.locator('#review-stage').isVisible(),false,'written-only review has no video controls');
 await teacherStudio.getByRole('textbox',{name:'Feedback for student',exact:true}).fill('Published from Studio');
 await teacherStudio.getByRole('textbox',{name:'Private note for student',exact:true}).fill('Retained local private draft');
 await teacherStudio.getByRole('button',{name:'Refresh written responses',exact:true}).click();
 await teacherStudio.getByRole('textbox',{name:'Feedback for student',exact:true}).waitFor();
 assert.equal(await teacherStudio.getByRole('textbox',{name:'Feedback for student',exact:true}).inputValue(),'Published from Studio');
 assert.equal(await teacherStudio.getByRole('textbox',{name:'Private note for student',exact:true}).inputValue(),'Retained local private draft');
 await teacherStudio.getByRole('button',{name:'Save written feedback',exact:true}).click();await teacherStudio.getByText('Saved.',{exact:true}).waitFor();
 await teacherStudio.getByRole('button',{name:'Publish written feedback',exact:true}).click();await teacherStudio.getByText('Written feedback published.',{exact:true}).waitFor();
 assert.equal((await f.send('GET',f.path)).feedback.published_feedback,'Published from Studio');
 await studio.bringToFront();await studio.evaluate(()=>window.dispatchEvent(new Event('focus')));await studio.getByText('Published from Studio',{exact:true}).waitFor();
 for(const width of [1360,375,320]){await teacherStudio.setViewportSize({width,height:900});assert.equal(await teacherStudio.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);}
 await teacherStudio.screenshot({path:resolve(import.meta.dirname,'../test-results/replacement-studio.png'),fullPage:true});
});
