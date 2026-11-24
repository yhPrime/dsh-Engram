import { readStore, visibleExperiences } from "../kernel/store.js";
const d="C:\\Users\\yh\\WorkDeepSeek\\.exp";
const a=visibleExperiences(readStore(d)).length, b=visibleExperiences(readStore(d)).length;
console.log("库连读:", a, b, a===b&&a===240?"稳定240":"异常");
