# Optional: GitHub Actions OIDC deploy role (push to ECR + deploy via SSM). Set github_repo = "org/repo".
variable "github_repo" {
  type    = string
  default = ""
}
variable "create_github_oidc_provider" {
  type        = bool
  default     = false
  description = "Set true only if the account doesn't already have the token.actions.githubusercontent.com provider"
}

resource "aws_iam_openid_connect_provider" "github" {
  count          = var.github_repo != "" && var.create_github_oidc_provider ? 1 : 0
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}
data "aws_iam_openid_connect_provider" "github" {
  count = var.github_repo != "" && !var.create_github_oidc_provider ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

locals {
  github_oidc_arn = var.github_repo == "" ? "" : (var.create_github_oidc_provider ? aws_iam_openid_connect_provider.github[0].arn : data.aws_iam_openid_connect_provider.github[0].arn)
}

resource "aws_iam_role" "deploy" {
  count = var.github_repo != "" ? 1 : 0
  name  = "${local.n}-github-deploy"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = local.github_oidc_arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = { "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com" }
        StringLike   = { "token.actions.githubusercontent.com:sub" = ["repo:${var.github_repo}:ref:refs/heads/main", "repo:${var.github_repo}:environment:production"] }
      }
    }]
  })
}

resource "aws_iam_role_policy" "deploy" {
  count = var.github_repo != "" ? 1 : 0
  name  = "${local.n}-deploy"
  role  = aws_iam_role.deploy[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["ecr:GetAuthorizationToken"], Resource = "*" },
      { Effect = "Allow", Action = ["ecr:BatchCheckLayerAvailability", "ecr:InitiateLayerUpload", "ecr:UploadLayerPart", "ecr:CompleteLayerUpload", "ecr:PutImage", "ecr:BatchGetImage"], Resource = aws_ecr_repository.this.arn },
      { Effect = "Allow", Action = ["kms:GenerateDataKey", "kms:Decrypt"], Resource = aws_kms_key.this.arn },
      { Effect = "Allow", Action = ["ssm:SendCommand"], Resource = [aws_instance.app.arn, "arn:${data.aws_partition.p.partition}:ssm:${var.region}::document/AWS-RunShellScript"] },
      { Effect = "Allow", Action = ["ssm:GetCommandInvocation", "ssm:ListCommandInvocations"], Resource = "*" },
    ]
  })
}

output "github_deploy_role_arn" {
  value = var.github_repo != "" ? aws_iam_role.deploy[0].arn : null
}
