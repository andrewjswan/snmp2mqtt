import { readFileSync } from "fs"
import { loadConfig } from "./config"
import { createHomeAssistantTopics } from "./home_assistant"
import { createLogger } from "./log"
import { createClient } from "./mqtt"
import { Target } from "./snmp"
import { TargetConfig } from "./types"

const config = loadConfig()
const log = createLogger(config.log)

;(async () => {
  const version: string = JSON.parse(
    readFileSync(`${__dirname}/../package.json`).toString(),
  ).version

  log.main(`Starting snmp2mqtt v${version}...`)

  const mqtt = await createClient(config.mqtt, log, version)

  if (config.homeassistant.discovery) {
    await createHomeAssistantTopics(
      mqtt,
      config.targets,
      config.homeassistant.prefix,
      version,
    )
  }

  const publishResponses = async (
    sensorValues: Array<string | number | bigint | Error>,
    switchValues: Array<string | number | bigint | Error>,
    target: TargetConfig,
  ) => {
    const promises: Array<Promise<any>> = []

    for (const i in sensorValues) {
      const value = sensorValues[i]
      const sensor = target.sensors[i]

      if (value instanceof Error) {
        log.warning(
          `Error ${value.message} fetching sensor ${JSON.stringify(
            sensor,
          )} from ${target.host}`,
        )

        promises.push(
          mqtt.publish(mqtt.sensorStatusTopic(sensor, target), mqtt.OFFLINE),
        )
      } else {
        log.info(
          `[${target.host}] ${sensor.name}: ${value}${
            sensor.unit_of_measurement ? `${sensor.unit_of_measurement}` : ""
          }`,
        )

        promises.push(
          mqtt.publish(mqtt.sensorValueTopic(sensor, target), value),
          mqtt.publish(mqtt.sensorStatusTopic(sensor, target), mqtt.ONLINE),
        )
      }
    }

    for (const i in switchValues) {
      const value = switchValues[i]
      const sw = target.switches[i]

      if (value instanceof Error) {
        log.warning(
          `Error ${value.message} fetching switch ${JSON.stringify(
            sw,
          )} from ${target.host}`,
        )

        promises.push(
          mqtt.publish(mqtt.switchStatusTopic(sw, target), mqtt.OFFLINE),
        )
      } else {
        log.info(`[${target.host}] ${sw.name}: ${value}`)

        promises.push(
          mqtt.publish(mqtt.switchValueTopic(sw, target), value),
          mqtt.publish(mqtt.switchStatusTopic(sw, target), mqtt.ONLINE),
        )
      }
    }

    await Promise.all(promises)
  }

  const clients: Target[] = []

  for (const target of config.targets) {
    const client = new Target(target, log)
    client.on("response", publishResponses)

    for (const sw of target.switches) {
      await mqtt.subscribe(
        mqtt.switchCommandTopic(sw, target),
        async (payload) => {
          try {
            log.info(`[${target.host}] Setting switch ${sw.name} to ${payload}`)
            await client.set(sw, payload)
          } catch (err) {
            log.error(
              `Error setting switch ${sw.name} on ${target.host}: ${err}`,
            )
          }
        },
      )
    }

    client.connect()

    clients.push(client)
  }

  const pauseClients = () => {
    log.warning("MQTT client disconnected")
    clients.forEach((client) => client.pause())
  }

  mqtt.on("close", pauseClients)

  mqtt.on("connect", () => {
    clients.forEach((client) => client.resume())
  })

  const exit = async (code: number = 0) => {
    log.main("Exiting program...")
    mqtt.off("close", pauseClients)

    await mqtt.end()

    for (const client of clients) {
      await client.end()
    }

    process.exit(code)
  }

  process.on("SIGINT", async () => {
    log.main("Caught interrupt signal, exiting gracefully...")
    await exit(0)
  })

  process.on("unhandledRejection", async (error) => {
    log.error(`Unhandled rejection - ${error}`)
    await exit(1)
  })
})()
