/* UI geometry regression checks: read-only source inspection, no API/DB calls.
 * node --test tests/ui-icon-layout.test.js
 */
"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"../redesign.js"),"utf8");
const dashboard=fs.readFileSync(path.join(__dirname,"../modules/dashboard.js"),"utf8");
const alignmentFiles=["ui-alignment.css","ui-alignment-orders.css",
 "ui-alignment-home-calendar.css","ui-alignment-mobile.css"];
const css=alignmentFiles.map(file=>fs.readFileSync(path.join(__dirname,"..",file),"utf8")).join("");
const ordersCSS=fs.readFileSync(path.join(__dirname,"../orders-polish.css"),"utf8");
const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
test("metric icons are adjacent to labels, while values remain a separate column",()=>{
 assert.ok(source.includes('heading.append(icon,boxText("small",label))'));
 assert.ok(source.includes('card.append(heading,statBody)'));
 assert.ok(source.includes('statBody.append(boxText("strong",item.value,"rd-accent"),boxText("span",item.hint,"rd-stat-hint"))'));
 assert.ok(!source.includes("card.append(icon,body)"));
});
test("global alignment stylesheet wins over earlier theme rules",()=>{
 const links=[...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(match=>match[1]);
 const i=links.findIndex(href=>/^\/ui-alignment\.css(?:\?|$)/.test(href));
 assert.ok(i>=0);
 assert.deepEqual(links.slice(i,i+alignmentFiles.length).map(href=>href.split("?")[0]),
   alignmentFiles.map(file=>"/"+file));
 const moneyIndex=links.findIndex(href=>/^\/money-workspace\.css(?:\?|$)/.test(href));
 assert.ok(moneyIndex>i+alignmentFiles.length-1,"money workspace keeps its downstream overrides");
 assert.deepEqual(links.slice(-2).map(href=>href.split("?")[0]),
   ["/orders-workspace.css","/app-shell.css"],"shared shell geometry follows the orders styles");
 assert.ok(css.includes(".rd-stat .rd-stat-body strong.rd-accent"));
 assert.ok(css.includes(".rd-stat .rd-stat-body .rd-stat-hint"));
 assert.ok(css.includes(".rd-nav-btn .rd-icon .rd-svgicon"));
 assert.ok(css.includes(".rd-panel-heading>.rd-svgicon"));
});
test("icon alignment covers desktop and compact phone widths",()=>{
 assert.ok(css.includes("@media(max-width:790px)"));
 assert.ok(css.includes("@media(max-width:390px)"));
 assert.ok(css.includes("flex:0 0 23px"));
 assert.ok(css.includes("flex:0 0 38px"));
});
test("AI shortcuts use a single icon and a separate label on the assistant screen",()=>{
 const assistant=fs.readFileSync(path.join(__dirname,"../ai.html"),"utf8");
 assert.match(assistant,/symbol\.setAttribute\("aria-hidden","true"\);symbol\.textContent=suggestion\.icon/);
 assert.match(assistant,/copy\.textContent=suggestion\.label/);
 assert.doesNotMatch(dashboard,/panel\("ai"/);
});
test("chart tooltips are event-driven; missing customer names cannot crash summary",()=>{
 assert.ok(dashboard.includes("hideChartTip()"));
 assert.ok(dashboard.includes('svg.addEventListener("mouseleave",hideChartTip)'));
 assert.ok(dashboard.includes('String(o.name||"").toLocaleLowerCase("ru")'));
 new Function(dashboard);
});

test("order KPI cards cannot collapse headings into old 46px CSS grid column",()=>{
 const cardRule=ordersCSS.match(/body\.rd #rdOrderStats \.rd-stat\s*\{([^}]*)\}/);
 assert.ok(cardRule,"expected a scoped order KPI layout rule");
 assert.match(cardRule[1],/display:\s*flex\s*;\s*flex-direction:\s*column/);
 assert.doesNotMatch(cardRule[1],/grid-template-columns/);
 assert.match(ordersCSS,/body\.rd #rdOrderStats \.rd-stat \.rd-stat-heading\s*\{[^}]*width:100%/);
 assert.match(ordersCSS,/body\.rd #rdOrderStats \.rd-stat \.rd-stat-heading small\s*\{[^}]*word-break:normal/);
 assert.match(ordersCSS,/body\.rd #rdOrderStats \.rd-stat-body strong\s*\{[^}]*margin:0!important/);
 assert.doesNotMatch(ordersCSS,/grid-template-columns:\s*(?:46|35|32)px\s+minmax\(0,1fr\)/);
});
