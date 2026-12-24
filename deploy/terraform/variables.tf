variable "region" {
  type = string
  default = "us-east-1"
}
variable "environment" {
  type = string
  default = "prod"
}
variable "name" {
  type = string
  default = "forxflow"
}
variable "vpc_id" {
  type = string
  description = "Existing VPC"
}
variable "private_subnet_id" {
  type = string
  description = "Private subnet (with NAT or VPC endpoints) for the instance"
}
variable "public_subnet_ids" {
  type = list(string)
  description = "At least two public subnets in different AZs for the ALB"
}
variable "domain_name" {
  type = string
  description = "e.g. flow.webforxtech.com"
}
variable "route53_zone_id" {
  type = string
  description = "Hosted zone for domain_name (used for the ALB alias and ACM DNS validation)"
}
variable "instance_type" {
  type = string
  default = "t3.medium"
}
variable "data_volume_gb" {
  type = number
  default = 50
}
variable "image_tag" {
  type = string
  default = "1.0.0"
}
variable "allowed_cidrs" {
  type        = list(string)
  default     = ["0.0.0.0/0"]
  description = "Who may reach the ALB. Webhooks from SaaS (GitHub, Taiga cloud, Google) need public access; restrict if only VPN users + internal tools call it."
}
variable "egress_allow_hosts" {
  type = string
  default = ""
  description = "FORXFLOW_EGRESS_ALLOW_HOSTS — internal hosts workflows may call (Forgejo, Mattermost, Ollama)"
}
variable "alarm_email" {
  type = string
  default = ""
  description = "Email subscribed to alarms (confirm the subscription email)"
}
variable "tags" {
  type = map(string)
  default = {}
}
