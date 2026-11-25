# 开发指南 / Development Guide

## 中文

### 开发与测试

在 VS Code 中打开项目目录，按 `F5` 启动扩展开发宿主。运行测试：

```text
npm test
```

### 打包

需要 Node.js 22 或更新版本。首次打包会下载 `@vscode/vsce`：

```text
npm run package
```

安装包生成在 `dist` 目录中。打包成功后会自动删除该目录中其他版本的 LogVeil 安装包；打包失败时保留已有安装包。发布前请确认版本号、更新 [更新说明](../CHANGELOG.md)、重新打包并安装验证。

### 自动发布

在 Visual Studio Marketplace 的 `sanshixiong` 发布者页面创建 Trusted Publishing 策略：Repository owner 填 `sanshixiong`，Repository 填 `logveil`，Workflow 填 `publish.yml`，Environment 留空。

确认 `package.json` 版本和 [更新说明](../CHANGELOG.md) 中的同名版本章节，然后提交并推送到 `main`。在 GitHub 仓库的 **Actions → Publish extension → Run workflow** 中选择 `main` 并运行。

工作流会检查 GitHub 标签和 Release 是否已存在，运行测试，通过 OIDC 发布到插件市场，再为当前提交创建版本标签和 GitHub Release。Release notes 来自更新说明的对应版本章节，无需保存个人访问令牌。仅允许可信人员运行发布工作流或创建发布标签，并在发布前审查对应提交。

如果工作流失败，请先查看 Actions 日志，并到 Marketplace 确认该版本是否已发布：

- **尚未发布**：修复问题后重新运行。已存在的 GitHub 标签或 Release 会阻止运行，需先核实并由维护者处理。
- **已经发布**：不要重复发布该版本。如果创建标签或 GitHub Release 的步骤失败，请按照 Actions 日志中的提交 SHA 和版本，在 GitHub 手动补建缺失的标签或 Release，并从更新说明复制对应内容。已发布版本号不能重复使用。

## English

### Development and tests

Open the project directory in VS Code and press `F5` to launch an Extension Development Host. Run the tests:

```text
npm test
```

### Packaging

Node.js 22 or later is required. The first run downloads `@vscode/vsce`:

```text
npm run package
```

The VSIX is created in `dist`. After a successful build, other versions of the LogVeil VSIX in that directory are removed; existing packages are preserved if the build fails. Before release, check the version, update the [changelog](../CHANGELOG.md), create a new package, and install it for verification.

### Automated publishing

Create a Trusted Publishing policy on the `sanshixiong` publisher page in Visual Studio Marketplace: set Repository owner to `sanshixiong`, Repository to `logveil`, Workflow to `publish.yml`, and leave Environment empty.

Check the `package.json` version and its matching section in the [changelog](../CHANGELOG.md), then commit and push to `main`. In the GitHub repository, select **Actions → Publish extension → Run workflow**, choose `main`, and run it.

The workflow checks for an existing GitHub tag or Release, runs tests, publishes to Marketplace via OIDC, and then creates a version tag and GitHub Release for the current commit. Release notes come from the matching changelog section; no personal access token is stored. Only allow trusted people to run the publishing workflow or create release tags, and review the commit before publishing.

If the workflow fails, check the Actions logs and confirm whether the version was published in Marketplace:

- **Not published**: Fix the issue and rerun. An existing GitHub tag or Release blocks the workflow and must first be reviewed and handled by a maintainer.
- **Already published**: Do not publish the same version again. If tag or GitHub Release creation failed, use the commit SHA and version from the Actions logs to manually create the missing tag or Release on GitHub, and copy the matching changelog section. Published version numbers cannot be reused.
