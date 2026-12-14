import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.js" with { type: "cf-worker" };

// 市场观察（Market Observer）— Cloudflare Worker 配置
//
// 部署前把下面两个占位符换成你自己的值：
// - accountId：Cloudflare Dashboard 登录后，在 Workers & Pages 页面右侧
//   （或任意域名概览页右侧）可看到 Account ID。
// - MARKET_KV 的 id：先创建一个 KV namespace 再填它的 id。创建方式任选其一：
//   Dashboard → Storage & Databases → KV → Create a namespace；
//   或用 cf CLI 创建后从输出/列表中取得 id。
// 填入真实值后请勿把它们提交到公开仓库（可用
// `git update-index --skip-worktree cloudflare.config.ts` 避免误提交）。
//
// 前端静态资源由 ./public 提供；Worker 先处理 /api/* 与 /oauth/*，
// 其余请求落到静态资源（SPA）。自定义域名不在此配置，部署后在
// Dashboard 为 Worker 绑定（Workers & Pages → 本 Worker → Settings →
// Domains & Routes），不绑定时使用 Cloudflare 默认域名亦可。
export default defineConfig({
	accountId: "YOUR_CLOUDFLARE_ACCOUNT_ID",
	worker: {
		name: "market-observer",
		compatibilityDate: "2026-12-10",
		entrypoint,
		env: {
			MARKET_KV: bindings.kv({ id: "YOUR_KV_NAMESPACE_ID" }),
		},
		assets: {
			// API 与 OAuth 回调永远先走 Worker；其余路径为前端 SPA。
			runWorkerFirst: ["/api/*", "/oauth/*"],
			notFoundHandling: "single-page-application",
		},
		// 每天 02:00 UTC：刷新财经日历快照缓存；每 10 分钟：刷新自选迷你线快照缓存
		// （scheduled handler，见 src/index.js）。
		triggers: [
			triggers.scheduled({ schedule: "0 2 * * *" }),
			triggers.scheduled({ schedule: "*/10 * * * *" }),
		],
	},
});
