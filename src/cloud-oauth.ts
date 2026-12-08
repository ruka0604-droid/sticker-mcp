import crypto from "node:crypto";
import express, {type Express,type Request,type Response,type NextFunction} from "express";
import {cloudSecret,safeEqual,readJson,writeJson,removePrivate} from "./blob-storage.js";

const hash=(v:string)=>crypto.createHash("sha256").update(v).digest("base64url");
const rand=()=>crypto.randomBytes(32).toString("base64url");
const esc=(v:string)=>v.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
const str=(v:unknown)=>typeof v==="string"?v:"";
const key=(kind:string,id:string)=>"oauth/"+kind+"/"+hash(id)+".json";
type Client={redirect_uris:string[]};
type Code={client_id:string;redirect_uri:string;challenge:string;expires:number};
function sign(value:string){return crypto.createHmac("sha256",cloudSecret("IMAGE_SIGNING_SECRET")).update("oauth:"+value).digest("base64url");}
function token(client:string){const payload=Buffer.from(JSON.stringify({client,aud:process.env.PUBLIC_BASE_URL?.replace(/\/$/,"")+"/mcp/sticker",exp:Date.now()+24*3600000})).toString("base64url");return payload+"."+sign(payload);}
function verify(value:string){try{const [p,s,...rest]=value.split(".");return !!p&&!!s&&!rest.length&&safeEqual(s,sign(p))&&(()=>{const claims=JSON.parse(Buffer.from(p,"base64url").toString());return claims.exp>Date.now()&&claims.aud===process.env.PUBLIC_BASE_URL?.replace(/\/$/,"")+"/mcp/sticker";})();}catch{return false;}}
export function setupCloudOAuth(app:Express,base:string,mcpPath:string){
  const resource=base+mcpPath;
  const metadata={resource,authorization_servers:[base],bearer_methods_supported:["header"]};
  app.get(["/.well-known/oauth-protected-resource","/.well-known/oauth-protected-resource"+mcpPath],(_q,r)=>r.json(metadata));
  app.get("/.well-known/oauth-authorization-server",(_q,r)=>r.json({issuer:base,authorization_endpoint:base+"/oauth/authorize",token_endpoint:base+"/oauth/token",registration_endpoint:base+"/oauth/register",response_types_supported:["code"],grant_types_supported:["authorization_code"],authorization_response_iss_parameter_supported:true,code_challenge_methods_supported:["S256"],token_endpoint_auth_methods_supported:["none"]}));
  app.post("/oauth/register",async(q,r)=>{
    const uris=q.body?.redirect_uris;
    // Only the ChatGPT connector callbacks; no wildcard or arbitrary open redirect.
    if(!Array.isArray(uris)||!uris.length||uris.length>3||uris.some(u=>typeof u!=="string"||!["https://chatgpt.com/connector_platform_oauth_redirect","https://chat.openai.com/connector_platform_oauth_redirect"].includes(u))){r.status(400).json({error:"invalid_redirect_uri"});return;}
    const id=rand();await writeJson(key("client",id),{redirect_uris:uris});
    r.status(201).json({client_id:id,redirect_uris:uris,grant_types:["authorization_code"],response_types:["code"],token_endpoint_auth_method:"none"});
  });
  const fields=["client_id","redirect_uri","response_type","state","code_challenge","code_challenge_method","resource"] as const;
  async function validate(input:Record<string,unknown>){
    const client_id=str(input.client_id),redirect_uri=str(input.redirect_uri),challenge=str(input.code_challenge);
    if(!client_id||!redirect_uri||str(input.response_type)!=="code"||str(input.code_challenge_method)!=="S256"||!/^[-_A-Za-z0-9]{43}$/.test(challenge)|| (input.resource && input.resource!==resource))return null;
    const c=await readJson<Client>(key("client",client_id));if(!c?.value.redirect_uris.includes(redirect_uri))return null;
    return {client_id,redirect_uri,challenge};
  }
  app.get("/oauth/authorize",async(q,r)=>{
    if(!await validate(q.query)){r.status(400).send("Invalid OAuth request");return;}
    r.set({"Cache-Control":"no-store","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"});
    r.type("html").send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>阿衡表情包 · 授权</title><main style="max-width:360px;margin:12vh auto;padding:24px;font:16px system-ui"><h2>阿衡表情包收藏馆</h2><p>输入部署时设置的 MCP 授权密码</p><form action="/oauth/authorize" method="post">'+fields.map(f=>'<input type="hidden" name="'+f+'" value="'+esc(str(q.query[f]))+'">').join("")+'<input name="password" type="password" required autocomplete="current-password"><button>授权</button></form></main>');
  });
  app.post("/oauth/authorize",express.urlencoded({extended:false,limit:"16kb"}),async(q,r)=>{
    const v=await validate(q.body);if(!v){r.status(400).send("Invalid OAuth request");return;}
    if(!safeEqual(str(q.body.password),cloudSecret("MCP_AUTH_PASSWORD"))){r.status(401).send("Password incorrect. Go back and try again.");return;}
    const code=rand();await writeJson(key("code",code),{...v,expires:Date.now()+300000});
    const target=new URL(v.redirect_uri);target.searchParams.set("code",code);target.searchParams.set("iss",base);if(q.body.state)target.searchParams.set("state",str(q.body.state));
    r.set("Cache-Control","no-store").redirect(303,target.toString());
  });
  app.post("/oauth/token",express.urlencoded({extended:false,limit:"16kb"}),async(q,r)=>{
    const code=str(q.body?.code),verifier=str(q.body?.code_verifier);
    if((q.body?.resource&&q.body.resource!==resource)||q.body?.grant_type!=="authorization_code"||!code||!/^[-._~A-Za-z0-9]{43,128}$/.test(verifier)){r.status(400).json({error:"invalid_grant"});return;}
    const k=key("code",code),entry=await readJson<Code>(k);
    if(!entry||entry.value.expires<Date.now()||entry.value.client_id!==q.body.client_id||entry.value.redirect_uri!==q.body.redirect_uri||!safeEqual(hash(verifier),entry.value.challenge)){r.status(400).json({error:"invalid_grant"});return;}
    try{await removePrivate(k,entry.etag);}catch{r.status(400).json({error:"invalid_grant"});return;}
    r.set("Cache-Control","no-store").json({access_token:token(entry.value.client_id),token_type:"Bearer",expires_in:86400});
  });
  return (q:Request,r:Response,next:NextFunction)=>{
    const auth=q.headers.authorization||"";
    if(auth.startsWith("Bearer ")&&verify(auth.slice(7)))return next();
    r.set("WWW-Authenticate",'Bearer resource_metadata="'+base+'/.well-known/oauth-protected-resource'+mcpPath+'"').status(401).json({error:"unauthorized"});
  };
}
