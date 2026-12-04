"use strict";

module.exports = function appVersion(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    res.status(405).end();
    return;
  }
  const sha = process.env.VERCEL_GIT_COMMIT_SHA;
  res.status(200).json({ commit: /^[a-f0-9]{40}$/i.test(sha || "") ? sha : null });
};
