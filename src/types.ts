import { LogLevelStrings } from "./log"

export interface MQTTConfig {
  host: string
  port?: number
  username?: string
  password?: string
  retain: boolean
  qos: 0 | 1 | 2
  client_id?: string
  keepalive?: number
  base_topic?: string
  host_name_as_target?: boolean
  ca?: string
  cert?: string
  key?: string
  clean: boolean
  reject_unauthorized?: boolean
}

export interface TargetConfig {
  host: string
  mac?: string
  sensors: SensorConfig[]
  switches: SwitchConfig[]
  name?: string
  device_manufacturer?: string
  device_model?: string
  suggested_area?: string
  community?: string
  write_community?: string
  version?: VersionConfig
  port?: number
  scan_interval?: number
  username?: string
  auth_protocol?: "md5" | "sha"
  auth_key?: string
  priv_protocol?: "des" | "aes" | "aes256b" | "aes256r"
  priv_key?: string
}

export type VersionConfig = "1" | 1 | "2c" | 3 | "3"

export type SnmpValueType =
  | "Integer"
  | "OctetString"
  | "Gauge32"
  | "Counter32"
  | "Timeticks"
  | "IpAddress"
  | "OID"

export interface SensorConfig {
  oid: string
  name: string
  transform?: string
  template?: string
  unit_of_measurement?: string
  device_class?: string
  state_class?: string
  entity_category?: string
  icon?: string
  binary_sensor?: boolean
  availability_mode?: "all" | "any" | "latest" | "online"
}

export interface SwitchConfig {
  oid: string
  set_oid?: string
  name: string
  value_type: SnmpValueType
  payload_on?: string
  payload_off?: string
  state_on?: string
  state_off?: string
  command_template?: string
  transform?: string
  template?: string
  device_class?: string
  entity_category?: string
  icon?: string
  availability_mode?: "all" | "any" | "latest" | "online"
}

export interface Config {
  log: LogLevelStrings
  mqtt: MQTTConfig
  homeassistant: HomeAssistantConfig
  targets: Array<TargetConfig>
}

export interface HomeAssistantConfig {
  discovery: boolean
  prefix: string
}
