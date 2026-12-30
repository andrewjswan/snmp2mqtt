import { AsyncMqttClient, connectAsync, IClientOptions } from "async-mqtt"
import { EventEmitter } from "events"
import { readFileSync } from "fs"
import { Logger } from "./log"
import { MQTTConfig, SensorConfig, SwitchConfig, TargetConfig } from "./types"
import { slugify } from "./util"

const OFFLINE = "offline"
const ONLINE = "online"

const STATUS_TOPIC = "status"
const CONFIG_TOPIC = "config"

const connect = (config: MQTTConfig) => {
  const port = config.port ? config.port : config.ca ? 8883 : 1883

  const options: IClientOptions = {
    hostname: config.host,
    protocol: "mqtt",
    port,
    will: {
      topic: `${config.base_topic}/${STATUS_TOPIC}`,
      payload: OFFLINE,
      retain: config.retain,
      qos: config.qos,
    },
    clientId: config.client_id,
    clean: config.clean,
    keepalive: config.keepalive,
    reconnectPeriod: 5000,
    rejectUnauthorized: config.reject_unauthorized,
  }

  const logConfig = Object.assign({}, config)
  if (config.username) {
    logConfig.username = "[hidden]"
  }
  if (logConfig.password) {
    logConfig.password = "[hidden]"
  }
  console.log(logConfig)

  if (config.username) {
    options.username = config.username
  }

  if (config.password) {
    options.password = config.password
  }

  if (config.ca) {
    options.ca = readFileSync(config.ca)
    options.protocol = "mqtts"
  }

  if (config.cert) {
    options.cert = readFileSync(config.cert)
    options.protocol = "mqtts"
  }

  if (config.key) {
    options.key = readFileSync(config.key)
    options.protocol = "mqtts"
  }

  return connectAsync(options)
}

export const createClient = async (
  config: MQTTConfig,
  log: Logger,
  version: string,
) => {
  const emitter = new EventEmitter()
  const subscriptions = new Map<string, (payload: string) => void>()

  const client: AsyncMqttClient = await connect(config)

  const publish = (
    topic: string,
    message: string | Record<string, unknown> | number | bigint,
  ) => {
    if (!client.connected) {
      log.warning(`Skipping publish to ${topic}, MQTT connection closed`)
      return Promise.resolve(null)
    }
    const payload =
      typeof message === "object" ? JSON.stringify(message) : String(message)

    log.debug(
      `Writing to ${topic} (QOS: ${config.qos}, retain: ${
        config.retain ? "true" : "false"
      })`,
    )

    return client.publish(topic, payload, {
      qos: config.qos,
      retain: config.retain,
    })
  }

  const subscribe = async (topic: string, cb: (payload: string) => void) => {
    subscriptions.set(topic, cb)

    if (client.connected) {
      log.debug(`Subscribing to ${topic} (QOS: ${config.qos})`)
      await client.subscribe(topic, { qos: config.qos })
    }
  }

  client.on("message", (topic: string, message: Buffer) => {
    const handler = subscriptions.get(topic)
    if (handler) {
      handler(message.toString())
    }
  })

  const onConnect = async () => {
    await publish(`${config.base_topic}/${STATUS_TOPIC}`, ONLINE)
    await publish(`${config.base_topic}/${CONFIG_TOPIC}`, { version })

    for (const topic of subscriptions.keys()) {
      log.debug(`Subscribing to ${topic} (QOS: ${config.qos})`)
      await client.subscribe(topic, { qos: config.qos })
    }

    emitter.emit("connect")
  }

  client.on("close", async () => {
    emitter.emit("close")
  })

  client.on("connect", onConnect)

  await onConnect()

  const getTargetTopic = (target: TargetConfig) =>
    `${config.base_topic}/${config.host_name_as_target && target.name ? slugify(target.name) : target.host}`

  return {
    publish,
    subscribe,
    sensorStatusTopic: (sensor: SensorConfig, target: TargetConfig) =>
      `${getTargetTopic(target)}/${slugify(sensor.name)}/status`,
    sensorValueTopic: (sensor: SensorConfig, target: TargetConfig) =>
      `${getTargetTopic(target)}/${slugify(sensor.name)}/value`,
    switchStatusTopic: (sw: SwitchConfig, target: TargetConfig) =>
      `${getTargetTopic(target)}/${slugify(sw.name)}/status`,
    switchValueTopic: (sw: SwitchConfig, target: TargetConfig) =>
      `${getTargetTopic(target)}/${slugify(sw.name)}/value`,
    switchCommandTopic: (sw: SwitchConfig, target: TargetConfig) =>
      `${getTargetTopic(target)}/${slugify(sw.name)}/set`,
    STATUS_TOPIC: `${config.base_topic}/${STATUS_TOPIC}`,
    ONLINE,
    OFFLINE,
    on: (event: "close" | "connect", cb: () => void) => emitter.on(event, cb),
    off: (event: "close" | "connect", cb: () => void) => emitter.off(event, cb),
    end: async () => {
      await client.publish(`${config.base_topic}/${STATUS_TOPIC}`, OFFLINE)
      await client.end()
    },
    qos: config.qos,
  }
}

type ThenArg<T> = T extends PromiseLike<infer U> ? U : T
export type Client = ThenArg<ReturnType<typeof createClient>>
