terraform {
  required_version = ">= 1.6"
  required_providers {
    aws    = { source = "hashicorp/aws", version = ">= 5.40, < 7.0" }
    random = { source = "hashicorp/random", version = ">= 3.6" }
  }
  # Remote state with locking (recommended):
  # backend "s3" { bucket = "webforx-tfstate" key = "forxflow/prod.tfstate" region = "us-east-1" use_lockfile = true encrypt = true }
}

provider "aws" {
  region = var.region
  default_tags { tags = merge({ Project = "forxflow", Owner = "web-forx-technology-limited", Environment = var.environment, ManagedBy = "terraform" }, var.tags) }
}
