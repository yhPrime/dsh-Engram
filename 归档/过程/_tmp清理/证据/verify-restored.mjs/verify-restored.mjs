import { readStore, visibleExperiences } from "../kernel/store.js";
const d="C:\\Users\\yh\\WorkDeepSeek\\.exp";
const a=visibleExperiences(readStore(d)).length;
const b=visibleExperiences(readStore(d)).length;
console.log("真实库连读两次:", a, b, a===b&&a===335?"稳定335":"异常");
