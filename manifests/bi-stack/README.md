# bi-stack：DataEase / Superset / Metabase 演示栈

命名空间 `bi`，由 Argo CD Application `bi-stack` 同步本目录（selfHeal + prune）。

| 组件 | 端口(NodePort) | 说明 |
|---|---|---|
| Superset | 30088 | Apache Superset 4.1.2，管理员 admin/admin |
| DataEase | 30100 | DataEase v2.10.10（镜像 `docker.1panel.live/wojiushixiaobai/dataease:v2.10.10`） |
| Metabase | 30300 | 元数据库走 `bi/postgres` 的 `metabase` 库 |
| PostgreSQL | ClusterIP 5432 | 承载 superset / metabase 元数据 |

文件：

- `bi-stack.yaml`：Namespace、postgres、superset（含 ConfigMap `superset-config`、PVC）
- `dataease-metabase.yaml`：DataEase 及其 MySQL、Metabase、PVC
- `bi-db-init.yaml`：postgres 首次初始化执行的 SQL（`bi-db-init` ConfigMap）

## Secret 不入库（本仓库是公开仓库）

两个 Secret 需要**在同步前手工创建**，否则 pod 会卡在 CreateContainerConfigError：

```bash
kubectl -n bi create secret generic bi-db \
  --from-literal=POSTGRES_PASSWORD='<见密码库>' --dry-run=client -o yaml | kubectl apply -f -

kubectl -n bi create secret generic dataease-db \
  --from-literal=MYSQL_ROOT_PASSWORD='<见密码库>' --dry-run=client -o yaml | kubectl apply -f -
```

Argo 不管理这两个 Secret，也不会因 prune 删掉它们。

> 密码请从本机密码库/集群现状获取，不要提交到本仓库。