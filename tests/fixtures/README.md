# 真实旧版数据库样本

`legacy-d5f2493.json` 来源于提交 `d5f249348c94a294e0279808e7f4d33c48235290`。它由该提交的 `schema.ts`、`schema-migrations.ts`、`dialect.ts` 和 `auth/owner.ts` 在独立临时目录编译、运行后捕获，包含原版本 2 的完整初始化语句、原管理员及内容数据。它不是从当前 schema 删除新列构造的样本。

JSON 记录提交号、四个源文件的 SHA-256、SQL 和数据摘要。使用本地 Git 对象验证来源：

```sh
node scripts/capture-legacy-fixture.mjs --verify
```

重新运行旧代码生成等价样本：

```sh
node scripts/capture-legacy-fixture.mjs --output /tmp/legacy-d5f2493.json
```

需要本地 Git 中存在该提交。脚本只读取旧 Git 源码，在临时树和内存 SQLite 中运行，并在完成后删除临时树；默认输出到系统临时目录，不安装依赖，也不修改当前应用源码。旧版代码会生成随机管理员 ID、密码盐和当前初始化时间，所以重新捕获不会与固定样本逐字节相同。正式测试始终读取这里保存的固定 JSON。

样本里的邮箱、密码、哈希和图片仅属于这个测试站点。管理员密码由原提交的创建函数处理，并由原提交的登录函数验证过。内容包含文章、标签、父子评论、修订、旧链接、订阅与浏览事件；图片是固定的单像素 PNG。

`tests/lib/legacy-upgrade.test.ts` 在原 schema 上验证已有账号和 session，再执行当前迁移，核对管理员、文章 ID/正文/时间保持不变，以及重复升级的幂等性。相同契约也在 Miniflare D1 中执行。

`tests/integration/cross-backend-backup.test.ts` 使用明确指定的 `QUIETPRESS_TEST_CROSS_BACKUP_POSTGRES_URL` 独立数据库，执行 **旧 SQLite 升级后 → PostgreSQL → 全新 SQLite** 的完整备份恢复。该数据库会被清空内容表，不能指向现有站点。测试使用真实本地媒体目录与原始图片字节；每次恢复前关闭来源数据库并删除来源媒体目录，外部下载被设为失败，以验证备份自包含。它同时核对评论树、修订、旧链接以及目标站点管理员和 URL 的保留。
