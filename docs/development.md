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
