import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const files=new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/index.html',['index.html','text/html; charset=utf-8']],
  ['/app.js',['app.js','text/javascript; charset=utf-8']],
  ['/data.js',['data.js','text/javascript; charset=utf-8']],
  ['/style.css',['style.css','text/css; charset=utf-8']],
  ['/favicon.svg',['favicon.svg','image/svg+xml']],
]);

export async function startPreview(port=4173) {
  const server=createServer(async(request,response)=>{
    const entry=files.get(new URL(request.url,'http://localhost').pathname);
    if (!entry) {response.writeHead(404);response.end('Not found');return;}
    try {
      const content=await readFile(new URL('./dist/'+entry[0],import.meta.url));
      response.writeHead(200,{'content-type':entry[1],'cache-control':'no-store'});response.end(content);
    } catch {
      response.writeHead(500);response.end('Run node build.mjs before starting the preview.');
    }
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);server.listen(port,'127.0.0.1',resolve);
  });
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const server=await startPreview();
  console.log('Local: http://127.0.0.1:'+server.address().port);
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>server.close());
}
