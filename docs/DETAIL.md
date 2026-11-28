# 飞书 IM 兼容修复

这是针对 DSH v0.2.3-alpha.3 实验性飞书 IM 插件的临时补丁包，等官方修复后即可卸载。

## 修复内容

**斜杠命令解析**：飞书适配器把每条消息正文包在一个顶层 `<p>` 元素里，而 dsh-im 的
`parseCommand` 只检查顶层子元素，导致 `/new`、`/status`、`/stop` 等命令永远识别不出来。
本包在消息入库前，针对命令形态的消息把这一层 `<p>` 展开，让原生解析器看到顶层文本命令。
不修改任何 `node_modules` 文件。

**工作区登记**：IM 托管会话不会自动登记到任何工作区，因此在 Web 侧边栏不归到任何工作区下。
本包在会话出现后，把 dispatcher 会话 attach 到其 cwd 对应的工作区。

## 两个机器人

默认注册两个飞书应用，共用一个会话与工作区。四个凭据走环境变量：
`DSH_FEISHU_APP_ID` / `DSH_FEISHU_APP_SECRET`（机器人 1）与
`DSH_FEISHU_APP_ID_2` / `DSH_FEISHU_APP_SECRET_2`（机器人 2）。

## 安装

```sh
dsh plugin --profile web add github:CnsMaple/dsh-feishu-im-fix
```

安装后插件热加载即生效，无需重启：斜杠命令立刻可用，现有 IM 会话会自动归到对应工作区。后续 `/new` 得到的新会话也会自动登记。

## 卸载

官方修复后执行 `dsh plugin --profile web remove dsh-feishu-im-fix`。