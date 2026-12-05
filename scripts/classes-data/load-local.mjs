import {DatabaseSync} from 'node:sqlite';
import {resolve,join} from 'node:path';
import {readJson,readTeacher,verified,fixtureFingerprint} from './artifacts.mjs';
import {json,hash,VERSION} from './generate.mjs';
import {classRecords,validateClass,canParticipate} from '../../shared/classes-data/model.js';
import {encodeDocument} from '../../shared/classes-data/codec.js';
import {validateActivityRecord} from '../../shared/classes-data/contracts.js';

// Fixture-owned scratch schema: not the storage PR's application migration.
const schema=String.raw`
CREATE TABLE IF NOT EXISTS fixture_identity(id INTEGER PRIMARY KEY CHECK(id=1),fingerprint TEXT NOT NULL,complete INTEGER NOT NULL CHECK(complete IN (0,1)));
CREATE TABLE IF NOT EXISTS teachers(id TEXT PRIMARY KEY, digest TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS students(teacher TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(teacher,id),FOREIGN KEY(teacher) REFERENCES teachers(id));
CREATE TABLE IF NOT EXISTS classes(teacher TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(teacher,id),FOREIGN KEY(teacher) REFERENCES teachers(id));
CREATE TABLE IF NOT EXISTS memberships(teacher TEXT NOT NULL,class TEXT NOT NULL,student TEXT NOT NULL,PRIMARY KEY(teacher,class,student),FOREIGN KEY(teacher,class) REFERENCES classes(teacher,id),FOREIGN KEY(teacher,student) REFERENCES students(teacher,id));
CREATE TABLE IF NOT EXISTS versions(teacher TEXT NOT NULL,class TEXT NOT NULL,id TEXT NOT NULL,version INTEGER NOT NULL CHECK(version>0),definition TEXT NOT NULL,PRIMARY KEY(teacher,class,id,version,definition),FOREIGN KEY(teacher,class) REFERENCES classes(teacher,id));
CREATE TABLE IF NOT EXISTS rosters(teacher TEXT NOT NULL,class TEXT NOT NULL,id TEXT NOT NULL,version INTEGER NOT NULL,definition TEXT NOT NULL,student TEXT NOT NULL,PRIMARY KEY(teacher,class,id,version,definition,student),FOREIGN KEY(teacher,class,id,version,definition) REFERENCES versions(teacher,class,id,version,definition),FOREIGN KEY(teacher,class,student) REFERENCES memberships(teacher,class,student));
CREATE TABLE IF NOT EXISTS activity(teacher TEXT NOT NULL,event TEXT NOT NULL,class TEXT NOT NULL,id TEXT NOT NULL,version INTEGER NOT NULL,definition TEXT NOT NULL,student TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('started','submitted')),accepted_at INTEGER NOT NULL,PRIMARY KEY(teacher,event),FOREIGN KEY(teacher,class,id,version,definition,student) REFERENCES rosters(teacher,class,id,version,definition,student));
CREATE TABLE IF NOT EXISTS documents(teacher TEXT NOT NULL,id TEXT NOT NULL,digest TEXT NOT NULL,raw_bytes INTEGER NOT NULL,PRIMARY KEY(teacher,id),FOREIGN KEY(teacher,id) REFERENCES classes(teacher,id));
`;
const ddl=schema+String.raw`
CREATE TABLE IF NOT EXISTS chunks(teacher TEXT NOT NULL,doc TEXT NOT NULL,ordinal INTEGER NOT NULL,raw_hash TEXT NOT NULL,gzip_hash TEXT NOT NULL,gzip BLOB NOT NULL,PRIMARY KEY(teacher,doc,ordinal),FOREIGN KEY(teacher,doc) REFERENCES documents(teacher,id));
`;
export async function loadLocal(directory,database,expectedFingerprint,{stopAfter=Infinity}={}){
  const root=resolve(directory),manifest=await readJson(join(root,'manifest.json'));
  const fingerprint=fixtureFingerprint(manifest);
  if(!manifest.complete||manifest.identity.synthetic!==true||manifest.identity.version!==VERSION||fingerprint!==expectedFingerprint)throw new Error('Explicit synthetic fixture fingerprint required');
  if(!database.endsWith('.classes-fixture.sqlite'))throw new Error('Only dedicated local .classes-fixture.sqlite files are permitted');
  if(manifest.counts.teachers>50||manifest.counts.students>3000||manifest.counts.classes>3150||manifest.counts.items>252000||manifest.counts.events>45000||manifest.counts.memberships>189000||manifest.teachers.length!==manifest.counts.teachers)throw new Error('Fixture row cap exceeded');
  for(const f of manifest.stress.flatMap(s=>s.files))await verified(root,f);
  const db=new DatabaseSync(resolve(database));
  try{
    db.exec('PRAGMA foreign_keys=ON');
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    if(tables.length&&!tables.some(t=>t.name==='fixture_identity'))throw new Error('Refusing existing non-fixture database');
    db.exec(ddl);
    const identity=db.prepare('SELECT * FROM fixture_identity WHERE id=1').get();
    if(identity&&identity.fingerprint!==fingerprint)throw new Error('Target fingerprint mismatch');
    if(!identity)db.prepare('INSERT INTO fixture_identity VALUES(1,?,0)').run(fingerprint);
    const insert=(table,n)=>db.prepare('INSERT INTO '+table+' VALUES('+Array(n).fill('?').join(',')+')');
    const p={teacher:insert('teachers',2),student:insert('students',2),course:insert('classes',2),membership:insert('memberships',3),version:insert('versions',5),roster:insert('rosters',6),event:insert('activity',9),doc:insert('documents',4),chunk:insert('chunks',6)};
    let completed=0;
    const seenTeachers=new Set();
    for(const entry of manifest.teachers){
      if(seenTeachers.has(entry.teacher_id))throw new Error('Duplicate teacher');seenTeachers.add(entry.teacher_id);
      const data=await readTeacher(root,entry),t=data.workspace.teacher_id;
      if(data.version!==VERSION||data.seed!==manifest.identity.seed||data.clock!==manifest.identity.clock)throw new Error('Teacher fixture identity mismatch');
      const prior=db.prepare('SELECT digest FROM teachers WHERE id=?').get(t);
      if(prior){if(prior.digest!==entry.raw_sha256)throw new Error('Restart digest mismatch');continue;}
      if(completed>=stopAfter)return {complete:false,fingerprint};
      if(data.students.length>60||data.workspace.classes.length>63||data.events.length>900||data.memberships.length>3780)throw new Error('Teacher row cap exceeded');
      const seen=new Set(),targets=new Map(),active=new Set();
      const actualItems=data.workspace.classes.reduce((n,c)=>n+c.units.reduce((m,u)=>m+u.items.length,0),0);
      if(actualItems>5040||actualItems!==entry.counts.items||data.workspace.classes.some(c=>c.units.length>8||c.units.some(u=>u.items.length>10)))throw new Error('Item row cap or count mismatch');
      db.exec('BEGIN IMMEDIATE');
      try{
        p.teacher.run(t,entry.raw_sha256);
        for(const s of data.students)p.student.run(t,s);
        for(const c of data.workspace.classes)p.course.run(t,c.id);
        for(const m of data.memberships){if(m.teacher_id!==t||!m.active||m.revision!==1)throw new Error('Unexpected fixture membership');p.membership.run(t,m.class_id,m.student_id);active.add(json([m.class_id,m.student_id]));}
        for(const c of data.workspace.classes){
          for await(const record of validateClass(classRecords(c),{seen})){void record;}
          for(const u of c.units)for(const a of u.items)if(a.type==='assignment'){
            const key=[t,c.id,a.id,a.version,a.definition_revision];p.version.run(...key);
            targets.set(a.id,{course:c,unit:u,item:a});
            for(const s of a.submission_student_ids)p.roster.run(...key,s);
          }
          const encoded=await encodeDocument(Buffer.from(json(c)),{teacher_id:t,doc_id:c.id,kind:c.ends_at<=data.clock?'archived-class':'working-class'});
          p.doc.run(t,c.id,encoded.descriptor.raw_sha256,encoded.descriptor.raw_bytes);
          for await(const {descriptor:d,gzip} of encoded.chunks)p.chunk.run(t,c.id,d.ordinal,d.raw_sha256,hash(gzip),gzip);
        }
        for(const event of data.events){
          validateActivityRecord(event);const {command:a,acceptance:b,student_id:s}=event,target=targets.get(a.assignment_id);
          if(!target||a.class_id!==target.course.id||a.version!==target.item.version||a.definition_revision!==target.item.definition_revision||a.expected_policy_revision!==1||b.accepted_at>data.clock||!canParticipate({...target,membership:active.has(json([a.class_id,s])),eligible:target.item.submission_student_ids.includes(s),now:b.accepted_at}))throw new Error('Ineligible activity');
          p.event.run(t,b.event_id,a.class_id,a.assignment_id,a.version,a.definition_revision,s,a.kind,b.accepted_at);
        }
        db.exec('COMMIT');completed++;
      }catch(e){db.exec('ROLLBACK');throw e;}
    }
    for(const [table,key] of Object.entries({teachers:'teachers',students:'students',classes:'classes',memberships:'memberships',activity:'events'})){
      if(db.prepare('SELECT count(*) n FROM '+table).get().n!==manifest.counts[key])throw new Error('Imported count mismatch: '+table);
    }
    for(const row of db.prepare('SELECT gzip,gzip_hash FROM chunks').iterate())if(hash(row.gzip)!==row.gzip_hash)throw new Error('Stored BLOB digest mismatch');
    if(db.prepare('PRAGMA foreign_key_check').all().length||db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw new Error('SQLite integrity failure');
    db.prepare('UPDATE fixture_identity SET complete=1 WHERE id=1').run();
    return {complete:true,fingerprint,counts:manifest.counts,documents:db.prepare('SELECT count(*) n FROM documents').get().n,chunks:db.prepare('SELECT count(*) n FROM chunks').get().n};
  }finally{db.close();}
}
