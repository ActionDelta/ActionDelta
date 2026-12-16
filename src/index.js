"use strict";

import * as core from "@actions/core";
import * as github from "@actions/github";
import { run } from "./github.js";

run({ core, github, context: github.context }).catch((error) => {
  core.setFailed(error.message);
});
