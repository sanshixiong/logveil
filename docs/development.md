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

提交并推送代码后，推送与 `package.json` 版本一致的标签（例如版本 `1.0.0` 使用 `v1.0.0`）。GitHub Actions 会先检查版本并运行测试，再通过 OIDC 发布，无需保存个人访问令牌。可在 GitHub 仓库的 Actions 页面查看结果；已发布的版本号不能重复使用。

```text
git tag v1.0.0
git push origin v1.0.0
```

仅允许可信人员创建或更新发布标签，并在发布前审查对应提交。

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

After committing and pushing the code, push a tag matching the version in `package.json` (for example, `v1.0.0` for version `1.0.0`). GitHub Actions checks the version and runs tests before publishing via OIDC, without a personal access token. Check the repository's Actions page for the result; published version numbers cannot be reused.

```text
git tag v1.0.0
git push origin v1.0.0
```

Only allow trusted people to create or update release tags, and review the tagged commit before publishing.
