"use strict";

// Shared by the static builder and the operator API. Only public values here.
const PRIMARY_ORIGIN = "https://rabota-rust.vercel.app";
const PRIMARY_REF = "yedzfmibceboncrytbqz";
const PRIMARY_PUBLISHABLE_KEY = "sb_publishable_tSqbw3aeAgxYuzHhQurCuw_yDze4ZNn";
const PRIMARY_ALIAS = "https://rabota-sonkort19-6069s-projects.vercel.app";
const httpsOrigin = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function validateCompany({origin, url, publishableKey}) {
  if (typeof origin !== "string" || origin.length > 261 || !httpsOrigin.test(origin) ||
      origin === PRIMARY_ORIGIN || origin === PRIMARY_ALIAS || origin.endsWith(".supabase.co"))
    throw Error("Invalid company origin");
  if (typeof url !== "string" || !/^https:\/\/[a-z]{20}\.supabase\.co$/.test(url) ||
      url === "https://" + PRIMARY_REF + ".supabase.co")
    throw Error("Invalid company Supabase project");
  if (typeof publishableKey !== "string" || !/^sb_publishable_[a-zA-Z0-9_-]{20,128}$/.test(publishableKey) ||
      publishableKey === PRIMARY_PUBLISHABLE_KEY)
    throw Error("Invalid company publishable key");
}

module.exports = {validateCompany, PRIMARY_ORIGIN, PRIMARY_REF, PRIMARY_PUBLISHABLE_KEY};
