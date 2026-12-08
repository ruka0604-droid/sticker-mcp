# 阿衡表情包收藏馆 · V0.1.0 云端适配（测试版）

本分支只改造 sticker-mcp，不修改上游和其他仓库。原本地/stdio 入口仍保留；Vercel 使用 api/index.ts 与 src/cloud-server.ts。

## Vercel（Hobby，个人非商业使用）

1. 在 Vercel 创建单独的项目，导入 ruka0604-droid/sticker-mcp。Framework Preset 选 Other，Root Directory 保持仓库根目录。请选 dev/vercel-blob-v0.1.0 作为项目生产分支（不要合并 main）。若首次导入只能部署 main，先停止部署，进入项目 Settings > Git 修改生产分支，再从开发分支部署。不要修改其他项目。
2. 在 Storage 创建 **Private** Blob store（不能选择 Public），连接到本项目 Production 环境，确认自动注入 BLOB_READ_WRITE_TOKEN。不使用其他项目的存储。
3. 在 Settings > Environment Variables 设置下面四项，均选 Production。不要把密钥写入 GitHub、聊天、截图或 URL。
   - PUBLIC_BASE_URL：项目实际固定 HTTPS 域名，无结尾斜杠，例如 https://your-project.vercel.app。
   - ADMIN_TOKEN：独立随机长字符串，至少 24 字符；用于网页管理。
   - MCP_AUTH_PASSWORD：另一独立随机长字符串，至少 24 字符；仅用于 OAuth 授权。
   - IMAGE_SIGNING_SECRET：第三个独立随机长字符串，至少 24 字符；签名图片链接和 OAuth token；不要随意轮换。
   - BLOB_READ_WRITE_TOKEN：由 Private Blob 连接自动提供。
4. 重新部署开发分支。vercel.json 已指定安装、类型检查、widget 打包和 serverless 入口。安装暂用 npm install，新增依赖后的 lockfile 仍需在联网环境生成并提交。
5. 打开 /healthz，期望 ok:true、storage:private-blob。再打开 /admin，输入 ADMIN_TOKEN，上传一张非敏感测试图并添加中文标签。每张原图最多 3 MiB。
6. 在 ChatGPT 创建自定义插件，URL 为 PUBLIC_BASE_URL + /mcp/sticker，认证选 OAuth；若支持动态注册，Client ID/Secret 留空。输入 MCP_AUTH_PASSWORD 完成授权。此测试版仅支持 ChatGPT 的固定回调、PKCE S256 和动态注册，兼容性需实测。未支持 refresh token，授权到期（24小时）可能需重新连接。
7. 测试 list_available_stickers、send_sticker 和 create_sticker_upload；检查安卓官端是否显示 MCP Apps 图片。若安卓不显示，先用网页版验证，不要误判为存储故障。

## 验收清单

- [ ] Vercel 类型检查、构建和线上 /healthz 成功。
- [ ] 无管理 token 访问 /api/stickers 返回 401；无 OAuth token 访问 /mcp/sticker 返回 401。
- [ ] 上传 PNG / WebP / GIF，重新部署后图片、名称、标签仍在。
- [ ] 编辑名称、标签，刷新后保持；删除测试图片后目录与图片均不可访问。
- [ ] ChatGPT 完成 OAuth 和 MCP 初始化，查询中文标签，返回对应 widget。
- [ ] 一次性上传 URL 在另一个函数实例可使用，成功后不能重复使用；过期拒绝。
- [ ] 安卓和网页版分别实测。
- [ ] 检查 Blob 用量；Hobby 有限额，并非无限存储。

## 已知限制与安全边界

- 未经线上验收前勿上传私密图片。Blob 设为 private，但用于聊天显示的图片链接含长期 HMAC 签名；任何获得完整签名链接的人都能看到该图。删除图或轮换 IMAGE_SIGNING_SECRET 可撤销链接（浏览器短期缓存例外）。轮换该 secret 同时使旧 OAuth access token 失效。
- 为避免服务器端任意 URL 抓取（SSRF），云端暂不开放 add_sticker；可使用管理网页或一次性上传。原本地工具保留。
- 单图 3 MiB；仅接受受支持的图片格式，限制像素和帧数；没有大文件直传。
- OAuth client、过期未使用授权码和上传槽可能留在 private Blob 中，尚无自动清理任务；后续需补充清理、限流与更完整的 OAuth 测试。当前适用于单人低流量测试，不作为公共服务。
- 逐条元数据与图片分开存储，通过 ETag 防止同一条记录被静默覆盖；删除或创建中途故障可能留下孤立图片，需要后续维护清理。
- 本分支未经过真正的 Vercel 线上部署、真实 Blob 或安卓验证；不要将其当成已经上线的成品。

## 官方资料

- https://vercel.com/docs/vercel-blob
- https://vercel.com/docs/vercel-blob/using-blob-sdk
- https://vercel.com/docs/functions/limitations
- https://developers.openai.com/plugins/build/auth
