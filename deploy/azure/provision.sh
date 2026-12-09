#!/usr/bin/env bash
# Deploy a pinned BolCut revision to a single Azure host with local persistent storage.
set -euo pipefail
: "${AZURE_SUBSCRIPTION_ID:?Set the intended sponsorship subscription ID}"
region=${AZURE_LOCATION:-centralindia}
group=${AZURE_RESOURCE_GROUP:-bolcut-studio}
vm=bolcut-studio
revision=$(git rev-parse HEAD)
label="bolcut-$(printf '%s' "$AZURE_SUBSCRIPTION_ID-$group" | shasum -a 256 | cut -c1-12)"
fqdn="$label.$region.cloudapp.azure.com"
az account show --subscription "$AZURE_SUBSCRIPTION_ID" --output none
git ls-remote --heads origin | awk '{print $1}' | grep -Fx "$revision" >/dev/null || { echo 'Push the release commit before provisioning.' >&2; exit 1; }
config=$(mktemp)
trap 'rm -f "$config"' EXIT
sed -e "s/__REVISION__/$revision/g" -e "s/__FQDN__/$fqdn/g" "$(dirname "$0")/cloud-init.yaml" >"$config"
az group create --subscription "$AZURE_SUBSCRIPTION_ID" -n "$group" -l "$region" --output none
if az vm show --subscription "$AZURE_SUBSCRIPTION_ID" -g "$group" -n "$vm" --output none 2>/dev/null; then
  echo "VM already exists. Inspect its running release before updating." >&2
  exit 1
fi
az vm create --subscription "$AZURE_SUBSCRIPTION_ID" -g "$group" -n "$vm" --location "$region" \
  --image Ubuntu2404 --size "${AZURE_VM_SIZE:-Standard_B2as_v2}" --os-disk-size-gb 64 --storage-sku StandardSSD_LRS \
  --admin-username bolcutadmin --generate-ssh-keys --nsg-rule NONE \
  --public-ip-sku Standard --public-ip-address-dns-name "$label" --custom-data "$config" --output none
az vm open-port --subscription "$AZURE_SUBSCRIPTION_ID" -g "$group" -n "$vm" --port 80,443 --priority 1010 --output none
az vm run-command invoke --subscription "$AZURE_SUBSCRIPTION_ID" -g "$group" -n "$vm" \
  --command-id RunShellScript --scripts 'cloud-init status --wait' --query 'value[].message' -o tsv
curl --fail --silent --show-error --retry 15 --retry-all-errors --retry-delay 5 "https://$fqdn/health"
printf '\nStudio URL: https://%s\n' "$fqdn"
