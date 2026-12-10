import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { stickerViewHtml, STICKER_VIEW_MIME } from "../src/widget/sticker-view-html.js";
const app=express();
app.disable("x-powered-by");
app.use(express.json({limit:"64kb"}));
const imageUrl="https://pic1.imgdb.cn/i/0347a5GgMtVi2TMHkoEdYw.png";
const uri="ui://sticker-view/superbed-test-v1.html";
const origins=["https://pic1.imgdb.cn"];
const meta={ui:{csp:{resourceDomains:origins,connectDomains:[]}},"openai/widgetCSP":{resource_domains:origins,connect_domains:[]}};
const widget={ui:{resourceUri:uri},"openai/outputTemplate":uri};
app.get(["/","/healthz"],(_q,r)=>r.json({ok:true,mode:"read-only-superbed-test",mcp:"/mcp/sticker"}));
app.all("/mcp/sticker",async(q,r)=>{
 const server=new McpServer({name:"sticker-superbed-test",version:"0.1.0"});
 server.registerResource("sticker-test",uri,{mimeType:STICKER_VIEW_MIME,_meta:meta},async()=>({contents:[{uri,mimeType:STICKER_VIEW_MIME,text:stickerViewHtml(),_meta:meta}]}));
 server.registerTool("test_sticker",{title:"Test sticker display",description:"Display the single fixed public test avatar. Ask the user whether the image actually appears.",annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},_meta:widget},async()=>({content:[{type:"text",text:"Sticker display test. Rendering is not yet confirmed."}],structuredContent:{imageUrl,name:"头像测试",mimeType:"image/png"},_meta:widget}));
 const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
 r.on("close",()=>{void transport.close();void server.close();});
 try{await server.connect(transport);await transport.handleRequest(q,r,q.body);}catch{if(!r.headersSent)r.status(500).json({jsonrpc:"2.0",id:null,error:{code:-32603,message:"Test request failed"}});}
});
export default app;
