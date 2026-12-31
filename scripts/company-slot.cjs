"use strict";
// Prepare private deployment material offline. No database URL, Auth account,
// project creation, change to a live pool or deployment is needed here.
const fs=require("node:fs");
const path=require("node:path");
const {createHash,randomBytes}=require("node:crypto");
const {validateCompany}=require("./company-config.cjs");

function prepare(directory,env=process.env){
  const company={origin:env.RABOTA_COMPANY_ORIGIN,url:env.RABOTA_COMPANY_SUPABASE_URL,
    publishableKey:env.RABOTA_COMPANY_PUBLISHABLE_KEY};
  validateCompany(company);
  const reference=env.RABOTA_COMPANY_BACKUP_REFERENCE;
  if(!reference || !/^[a-zA-Z0-9._/-]{1,240}$/.test(reference))
    throw Error("Set RABOTA_COMPANY_BACKUP_REFERENCE to a verified backup identifier.");
  if(!directory)throw Error("Choose a new private directory outside the repository.");
  const output=path.join(fs.realpathSync(path.dirname(directory)),path.basename(directory));
  if(!path.relative(path.resolve(__dirname,".."),output).startsWith(".."+path.sep))
    throw Error("Keep private company files outside the repository.");
  const controlKey=randomBytes(32).toString("hex");
  const digest=createHash("sha256").update(controlKey,"ascii").digest("hex");
  // Combine both migrations in one transaction so an incomplete configuration
  // cannot accept an invitation. All interpolated values use strict alphabets.
  const migration=file=>{
    const sql=fs.readFileSync(path.resolve(__dirname,"../sql",file),"utf8");
    if((sql.match(/^BEGIN;$/gm)||[]).length!==1 || (sql.match(/^COMMIT;$/gm)||[]).length!==1)
      throw Error("Expected one transaction in "+file);
    return sql.replace(/^BEGIN;$/m,"").replace(/^COMMIT;$/m,"");
  };
  const script=[
    "\\set ON_ERROR_STOP on","BEGIN;",
    "SET LOCAL rabota.company_origin='"+company.origin+"';",
    "SET LOCAL rabota.company_ref='"+new URL(company.url).hostname.split(".")[0]+"';",
    "SET LOCAL rabota.company_control_hash='"+digest+"';",
    "SET LOCAL rabota.company_backup_reference='"+reference+"';",
    migration("company-instance/20261231022200_rabota_company_onboarding.sql"),
    migration("company-template/activate-wallet.sql"),
    "COMMIT;",""
  ].join("\n");
  fs.mkdirSync(output,{mode:0o700});
  const options={flag:"wx",mode:0o600};
  fs.writeFileSync(path.join(output,"pool.json"),JSON.stringify([{...company,controlKey}])+"\n",options);
  fs.writeFileSync(path.join(output,"install.sql"),script,options);
}
if(require.main===module)prepare(process.argv[2]);
module.exports=prepare;
