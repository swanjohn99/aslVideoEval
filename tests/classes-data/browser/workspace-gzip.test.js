import test from 'node:test';
import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';
import {randomBytes} from 'node:crypto';
import {MAX_PART_SIZE,splitCompressedWorkspace,encodeWorkspaceParts} from '../../../web/classes-data/workspace-gzip.js';

test('binary splitting preserves order and exact 1,800,000-byte boundaries',()=>{
    assert.equal(MAX_PART_SIZE,1_800_000);
    for (const size of [1,MAX_PART_SIZE-1,MAX_PART_SIZE,MAX_PART_SIZE+1,2*MAX_PART_SIZE,2*MAX_PART_SIZE+17]) {
        const compressed = new Uint8Array(size);
        for(let i=0;i<size;i++)compressed[i]=i%251;
        const parts=splitCompressedWorkspace(compressed);
        assert.equal(parts.length,Math.ceil(size/MAX_PART_SIZE));
        assert.ok(parts.every(part=>part instanceof Uint8Array&&part.length>0&&part.length<=MAX_PART_SIZE));
        assert.deepEqual(Buffer.concat(parts),Buffer.from(compressed));
    }
});

test('small complete workspace produces one gzip part and preserves Unicode',async()=>{
    const workspace={classes:[{title:'ASL 👋',units:[{items:[{title:'Lesson'}]}] }],archive_catalog:[],revision:4};
    const parts=await encodeWorkspaceParts(workspace);
    assert.equal(parts.length,1);
    assert.equal(gunzipSync(Buffer.concat(parts)).toString('utf8'),JSON.stringify(workspace));
});

test('large compressible workspace is sized after compression',async()=>{
    const workspace={classes:[{description:'A'.repeat(2*MAX_PART_SIZE)}]};
    const parts=await encodeWorkspaceParts(workspace);
    assert.equal(parts.length,1);
    assert.equal(gunzipSync(Buffer.concat(parts)).toString('utf8'),JSON.stringify(workspace));
});

test('large compressed workspace splits one gzip stream and reassembles losslessly',async()=>{
    const workspace={classes:[{description:randomBytes(2_000_000).toString('base64')}],archive_catalog:[]};
    const parts=await encodeWorkspaceParts(workspace);
    assert.ok(parts.length>1);
    assert.equal(parts[0].length,MAX_PART_SIZE);
    assert.ok(parts.every(part=>part.length<=MAX_PART_SIZE));
    assert.equal(gunzipSync(Buffer.concat(parts)).toString('utf8'),JSON.stringify(workspace));
});
