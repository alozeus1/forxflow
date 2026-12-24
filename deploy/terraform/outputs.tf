output "url" {
  value = "https://${var.domain_name}"
}
output "ecr_repository_url" {
  value = aws_ecr_repository.this.repository_url
}
output "instance_id" {
  value = aws_instance.app.id
  description = "Connect with: aws ssm start-session --target <id>"
}
output "backup_bucket" {
  value = aws_s3_bucket.backup.bucket
}
output "encryption_secret_arn" {
  value = aws_secretsmanager_secret.enc.arn
}
output "kms_key_arn" {
  value = aws_kms_key.this.arn
}
