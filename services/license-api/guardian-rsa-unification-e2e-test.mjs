"use strict";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root=dirname(fileURLToPath(import.meta.url));
const db=new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys = ON");
for(const file of readdirSync(join(root,"migrations")).filter(x=>/^\d+_.*\.sql$/.test(x)).sort())
  db.exec(readFileSync(join(root,"migrations",file),"utf8"));

class Statement {
  constructor(sql){this.sql=sql;this.values=[];}
  bind(...v){this.values=v;return this;}
  async first(){return db.prepare(this.sql).get(...this.values)||null;}
  async all(){return {results:db.prepare(this.sql).all(...this.values)};}
  async run(){const r=db.prepare(this.sql).run(...this.values);return {meta:{changes:Number(r.changes||0)}};}
}
const D1={
  prepare(sql){return new Statement(sql);},
  async batch(statements){
    db.exec("BEGIN");
    try{const out=[];for(const s of statements){const r=db.prepare(s.sql).run(...s.values);out.push({meta:{changes:Number(r.changes||0)}});}db.exec("COMMIT");return out;}
    catch(e){db.exec("ROLLBACK");throw e;}
  }
};
const keys=crypto.generateKeyPairSync("rsa",{modulusLength:2048});
const publicKeyPem=keys.publicKey.export({type:"spki",format:"pem"});
const privateKeyPem=keys.privateKey.export({type:"pkcs8",format:"pem"});
const fingerprint=crypto.createHash("sha256").update(keys.publicKey.export({type:"spki",format:"der"})).digest("hex");
const studentId="guardian-rsa-e2e-student", unlinkedId="guardian-rsa-e2e-unlinked";
const licenseId="guardian-rsa-e2e-license", installationId="guardian-rsa-e2e-phone";
const createdAt=new Date().toISOString(), validFrom=new Date(Date.now()-60000).toISOString();
const validUntil=new Date(Date.now()+30*86400000).toISOString();
assert.equal(Number(db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get().v),21);
db.prepare("INSERT INTO student_accounts(student_id,full_name,grade_id,status,activation_status,created_at,updated_at) VALUES(?,?,?,'active','active',?,?)").run(studentId,"Synthetic RSA Student","grade6",createdAt,createdAt);
db.prepare("INSERT INTO student_accounts(student_id,full_name,grade_id,status,activation_status,created_at,updated_at) VALUES(?,?,?,'active','inactive',?,?)").run(unlinkedId,"Synthetic Unlinked Student","grade6",createdAt,createdAt);
db.prepare("INSERT INTO licenses(license_id,code_hash,product_id,student_id,grade_id,academic_year,valid_from,valid_until,installation_binding,status,entitlement_json,created_at) VALUES(?,NULL,'tahouri-edu',?,'grade6','1405',?,?,?,'active','{}',?)").run(licenseId,studentId,validFrom,validUntil,installationId,createdAt);
db.prepare("INSERT INTO license_device_slots(license_id,device_type,installation_id,bound_at,public_key_pem,key_fingerprint) VALUES(?,'phone',?,?,?,?)").run(licenseId,installationId,createdAt,publicKeyPem,fingerprint);
db.prepare("INSERT INTO student_progress_snapshots(snapshot_id,student_id,license_id,device_key_id,schema_version,snapshot_date,payload_json,payload_hash,created_at) VALUES(?,?,?, ?,1,?,?,?,?)").run("guardian-rsa-e2e-snapshot",studentId,licenseId,fingerprint,createdAt.slice(0,10),JSON.stringify({completedActivities:12,earnedStars:36}),crypto.createHash("sha256").update("report").digest("hex"),createdAt);

const source=readFileSync(join(root,"worker.js"),"utf8");
const worker=(await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"))).default;
const origin="https://api.example.test";
const env={DB:D1,LICENSE_PRIVATE_KEY_PEM:privateKeyPem,LICENSE_PUBLIC_KEY_PEM:publicKeyPem,
  ADMIN_PASSWORD:"guardian-rsa-e2e-admin-password",ADMIN_ORIGIN:origin,APP_ORIGIN:origin,
  SERVICE_ENVIRONMENT:"test",GUARDIAN_OTP_TEST_MODE:"true",
  GUARDIAN_OTP_HMAC_SECRET:"guardian-rsa-e2e-hmac-secret-at-least-32-bytes"};
async function call(path,{method="GET",body,token,status=200}={}){
  const headers={Origin:origin};if(body!==undefined)headers["Content-Type"]="application/json";
  if(token)headers.Authorization="Bearer "+token;
  const response=await worker.fetch(new Request(origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)}),env);
  const raw=await response.text();let data;try{data=raw?JSON.parse(raw):{};}catch{throw new Error(path+" returned non-JSON: "+raw);}
  assert.equal(response.status,status,path+" HTTP "+response.status+": "+JSON.stringify(data));return data;
}
async function challenge(){
 return call("/api/students/guardian-link-requests/challenge",{method:"POST",body:{licenseId,deviceType:"phone",installationId,keyFingerprint:fingerprint}});
}
function proofBody(ch,purpose,requestId="",decision=""){
 const payload={purpose,requestId,decision,challengeId:ch.challengeId,nonce:ch.nonce,licenseId,
  studentId,deviceType:"phone",installationId,keyFingerprint:fingerprint,issuedAt:ch.issuedAt};
 const signature=crypto.sign("RSA-SHA256",Buffer.from(JSON.stringify(payload)),keys.privateKey).toString("base64");
 return {challengeId:ch.challengeId,nonce:ch.nonce,licenseId,deviceType:"phone",installationId,
  keyFingerprint:fingerprint,issuedAt:ch.issuedAt,signature,...(requestId?{requestId}:{}),...(decision?{decision}:{})};
}
try{
 const unauth=await call("/api/guardians/students",{status:401});assert.equal(unauth.authenticated,false);
 const otp=await call("/api/guardians/otp/request",{method:"POST",body:{fullName:"Synthetic E2E Guardian",mobile:"09120000001"},status:202});
 assert.match(otp.testCode,/^\d{6}$/);
 const login=await call("/api/guardians/otp/verify",{method:"POST",body:{challengeId:otp.challengeId,code:otp.testCode}});
 assert.equal(login.authenticated,true);const token=login.sessionToken;
 await call("/api/guardians/link-requests",{method:"POST",token,body:{studentId},status:202});
 await call("/api/guardians/students/"+studentId+"/report",{token,status:404});
 const wrong=await call("/api/students/guardian-link-requests/challenge",{method:"POST",body:{licenseId,deviceType:"phone",installationId,keyFingerprint:"0".repeat(64)},status:403});
 assert.equal(wrong.ok,false);
 const chPending=await challenge(), pendingBody=proofBody(chPending,"pending");
 await call("/api/students/guardian-link-requests/pending",{method:"POST",body:{...pendingBody,signature:Buffer.alloc(256).toString("base64")},status:401});
 const pending=await call("/api/students/guardian-link-requests/pending",{method:"POST",body:pendingBody});
 assert.equal(pending.requests.length,1);const requestId=pending.requests[0].requestId;
 const chResolve=await challenge(), approval=proofBody(chResolve,"resolve",requestId,"approve");
 const approved=await call("/api/students/guardian-link-requests/resolve",{method:"POST",body:approval});
 assert.equal(approved.linked,true);
 await call("/api/students/guardian-link-requests/resolve",{method:"POST",body:approval,status:409});
 const students=await call("/api/guardians/students",{token});
 assert.equal(students.students.length,1);assert.equal(students.students[0].studentId,studentId);
 assert.ok(!students.students.some(x=>x.studentId===unlinkedId));
 const report=await call("/api/guardians/students/"+studentId+"/report",{token});
 assert.equal(report.available,true);assert.equal(report.reports.length,1);
 assert.equal(report.reports[0].report.completedActivities,12);
 await call("/api/guardians/students/"+unlinkedId+"/report",{token,status:404});
 await call("/api/guardians/logout",{method:"POST",token,body:{}});
 await call("/api/guardians/students",{status:401});
 await call("/api/guardians/students/"+studentId+"/report",{token,status:401});
 assert.equal(db.prepare("PRAGMA foreign_key_check").all().length,0);
 console.log("PASS: OTP guardian session, RSA-bound student approval, replay rejection, linked-only list/report, logout revocation.");
} finally {db.close();}
