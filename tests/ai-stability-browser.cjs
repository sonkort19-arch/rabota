// The stage-07 workflow still invokes this file. Share the navigation suite's
// legacy URL checks, which also run in the full browser matrix.
"use strict";
const {chromium,webkit}=require("playwright");
const {legacyLinks}=require("./module-navigation-browser.cjs");
(async()=>{
  const engine=process.env.TEST_BROWSER==="webkit"?webkit:chromium;
  const browser=await engine.launch({executablePath:process.env.TEST_BROWSER_PATH||undefined});
  try {
    await legacyLinks(browser);
    console.log("PASS: retired chat links and navigation for all roles");
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
