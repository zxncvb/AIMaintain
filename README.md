# AIMaintain

本机 k3s 集群（WSL2 发行版 `k8s` + k3s v1.37.3）上用到的 Kubernetes 清单，按目录归档，
可直接被 Argo CD 当作 GitOps 源仓库同步。

## 目录

```
manifests/
  ollama/ollama.yaml          # Ollama 推理服务：Deployment + NodePort 31434 + local-path PVC 10Gi
  demo-nginx/demo.yaml        # 演示用 nginx：Deployment + NodePort 30080
argocd/
  ollama-application.yaml     # 把 manifests/ollama 交给 Argo CD 管理（自动同步 + 自愈）
```

## 手工下发

```bash
kubectl apply -f manifests/ollama/ollama.yaml
kubectl apply -f manifests/demo-nginx/demo.yaml
```

## 用 Argo CD 管理

```bash
kubectl apply -f argocd/ollama-application.yaml
```

之后 Argo CD 会持续对比 git 里的 `manifests/ollama` 和集群实际状态：

- 改 git（push 后）→ Argo 自动下发；
- 有人手工改集群 → `selfHeal` 自动纠回；
- git 里删掉的资源 → `prune` 从集群删除。

UI：`https://127.0.0.1:8080`（本机通过 `kubectl port-forward svc/argocd-server 8080:443` 暴露）。

## 说明

- Ollama 模型文件落在 PVC（local-path，实体在 `D:\Kubernetes\wsl\ext4.vhdx` 内）。
- 派生模型 `qwen2.5-lab` 由容器启动脚本基于 `qwen2.5:0.5b` 创建，`num_thread=4` 与 CPU limit 对齐。
- 本仓库只放清单，不含任何密钥或凭据。