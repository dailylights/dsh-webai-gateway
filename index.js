// dsh-deepseek-web-v4 包根入口（package.json main）
// 真正的插件实现位于 lib/index.js：gate、面板后端路由、引擎生命周期。
// 这里仅做契约转发，保证宿主按包名加载时拿到 name / inject / apply。
export { name, inject, apply } from './lib/index.js';
