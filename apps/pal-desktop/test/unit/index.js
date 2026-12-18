// 入口聚合：Node 22.15 的 `--test <目录>` 有回归，会把目录当模块加载；
// 本文件由 test/unit/package.json 的 main 指向，静态 import 所有测试文件，让目录命令可用。
// 只做注册，不含断言。新增 *.test.mjs 时必须在这里加一行。
import './identity.test.mjs';
import './pid.test.mjs';
import './records.test.mjs';
import './cli-args.test.mjs';
import './commands.test.mjs';
import './errors.test.mjs';
import './errors-codes.test.mjs';
import './status.test.mjs';
import './logs.test.mjs';
import './datahome.test.mjs';
import './contract-static.test.mjs';
import './book.test.mjs';
import './interfaces.test.mjs';
