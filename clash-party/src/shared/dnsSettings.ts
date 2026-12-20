export interface DnsSettingsInput {
  dns: IMihomoConfig['dns']
  hosts: IMihomoConfig['hosts']
  nameserverPolicy: IAppConfig['nameserverPolicy']
  useNameserverPolicy: boolean
}
