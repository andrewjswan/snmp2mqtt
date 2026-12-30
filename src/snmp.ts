import * as snmp from "net-snmp"

import {
  SensorConfig,
  SnmpValueType,
  SwitchConfig,
  TargetConfig,
  VersionConfig,
} from "./types"
import { EventEmitter } from "events"
import { Logger } from "./log"
import { toBigIntBE } from "bigint-buffer"

const versionToNetSnmp = (version?: VersionConfig) => {
  switch (version) {
    case "2c":
      return snmp.Version2c as number
    case 3:
    case "3":
      return snmp.Version3 as number
    default:
      return snmp.Version1 as number
  }
}

export declare interface Target {
  on(
    event: "response",
    listener: (
      sensorValues: Array<string | number | bigint | Error>,
      switchValues: Array<string | number | bigint | Error>,
      target: TargetConfig,
    ) => void,
  ): this
}

export class Target extends EventEmitter {
  private session: any
  private writeSession: any
  private interval?: NodeJS.Timer
  private ending: boolean = false

  public constructor(
    private options: TargetConfig,
    private log: Logger,
  ) {
    super()
  }

  public pause() {
    if (this.interval) {
      clearInterval(this.interval)
    }
  }

  public resume() {
    this.interval = setInterval(() => {
      this.fetch()
    }, this.getScanInterval())

    this.fetch()
  }

  public end() {
    this.ending = true

    const closeSession = (sess: any) =>
      new Promise<void>((res) => {
        if (!sess) {
          res()
          return
        }
        sess.on("close", () => {
          res()
        })
        sess.close()
      })

    return Promise.all([
      closeSession(this.session),
      this.writeSession !== this.session
        ? closeSession(this.writeSession)
        : Promise.resolve(),
    ]).then(() => {})
  }

  private getScanInterval() {
    return (this.options.scan_interval ?? 10) * 1000
  }

  public connect() {
    const scanIntervalMs = this.getScanInterval()

    const options: any = {
      port: this.options.port ?? 161,
      retries: 3,
      timeout: scanIntervalMs > 5000 ? 5000 : scanIntervalMs / 2,
      backoff: 1.0,
      version: versionToNetSnmp(this.options.version),
    }

    if (options.version === snmp.Version3) {
      const user: any = {
        name: this.options.username,
      }

      if (this.options.auth_key && this.options.priv_key) {
        user.level = snmp.SecurityLevel.authPriv
      } else if (this.options.auth_key && !this.options.priv_key) {
        user.level = snmp.SecurityLevel.authNoPriv
      } else {
        user.level = snmp.SecurityLevel.noAuthNoPriv
      }

      if (this.options.auth_protocol) {
        user.authProtocol = snmp.AuthProtocols[this.options.auth_protocol]
      }
      if (this.options.auth_key) {
        user.authKey = this.options.auth_key
      }

      if (this.options.priv_protocol) {
        user.privProtocol = snmp.PrivProtocols[this.options.priv_protocol]
      }
      if (this.options.priv_key) {
        user.privKey = this.options.priv_key
      }

      this.session = snmp.createV3Session(this.options.host, user, options)
      this.writeSession = this.session
    } else {
      const community = this.options.community ?? "public"
      this.session = snmp.createSession(this.options.host, community, options)

      if (
        this.options.write_community &&
        this.options.write_community !== community
      ) {
        this.writeSession = snmp.createSession(
          this.options.host,
          this.options.write_community,
          options,
        )
      } else {
        this.writeSession = this.session
      }
    }

    this.session.on("close", () => {
      if (this.ending) {
        return
      }

      this.log.warning(`Target ${this.options.host} disconnected`)
      this.pause()

      setTimeout(() => {
        this.connect()
      }, 2000)
    })

    this.resume()
  }

  public close() {
    if (this.interval) {
      clearInterval(this.interval)
    }
  }

  private parseVarbind(
    result: any,
    item: SensorConfig | SwitchConfig,
  ): string | number | bigint | Error {
    if (snmp.isVarbindError(result)) {
      return new Error(snmp.varbindError(result))
    }

    let { value, type } = result as {
      value: string | number | Buffer | bigint
      type: any
    }

    switch (type) {
      case snmp.ObjectType.Counter64:
        value = toBigIntBE(value as Buffer)
        break
      case snmp.ObjectType.OctetString:
        value = value.toString()
        break
    }

    if (Buffer.isBuffer(value)) {
      value = value.toString()
    }

    if (item.transform) {
      value = eval(item.transform)
    }

    return value
  }

  public async set(sw: SwitchConfig, rawValue: string): Promise<void> {
    const targetOid = sw.set_oid ?? sw.oid
    const objectType = this.resolveObjectType(sw.value_type)
    const parsedValue = this.formatSetValue(sw.value_type, rawValue)

    this.log.debug(
      `Setting ${targetOid} (${sw.value_type}) to ${parsedValue} on ${this.options.host}...`,
    )

    return new Promise((resolve, reject) => {
      this.writeSession.set(
        [
          {
            oid: targetOid,
            type: objectType,
            value: parsedValue,
          },
        ],
        (error: Error | null) => {
          if (error) {
            reject(error)
            return
          }

          this.fetch()
          resolve()
        },
      )
    })
  }

  private resolveObjectType(valueType: SnmpValueType) {
    switch (valueType) {
      case "OctetString":
        return snmp.ObjectType.OctetString
      case "Gauge32":
        return snmp.ObjectType.Gauge32
      case "Counter32":
        return snmp.ObjectType.Counter32
      case "Timeticks":
        return snmp.ObjectType.Timeticks
      case "IpAddress":
        return snmp.ObjectType.IpAddress
      case "OID":
        return snmp.ObjectType.OID
      case "Integer":
      default:
        return snmp.ObjectType.Integer
    }
  }

  private formatSetValue(
    valueType: SnmpValueType,
    rawValue: string,
  ): string | number {
    if (
      valueType === "Integer" ||
      valueType === "Gauge32" ||
      valueType === "Counter32" ||
      valueType === "Timeticks"
    ) {
      const num = Number(rawValue)
      if (Number.isNaN(num)) {
        throw new Error(
          `Invalid numeric value "${rawValue}" for SNMP type ${valueType}`,
        )
      }
      return num
    }

    return rawValue
  }

  private fetch() {
    const sensorOids = this.options.sensors.map((sensor) => sensor.oid)
    const switchOids = this.options.switches.map((sw) => sw.oid)
    const oids = [...sensorOids, ...switchOids]

    if (oids.length === 0) {
      return
    }

    this.log.debug(
      `Fetching ${sensorOids.length} sensors and ${switchOids.length} switches from ${this.options.host}...`,
    )

    this.session.get(
      oids,
      (error: Error, varbinds: Array<{ value: string | number }>) => {
        if (error) {
          const sensorErrors = sensorOids.map(() => error)
          const switchErrors = switchOids.map(() => error)

          this.emit("response", sensorErrors, switchErrors, this.options)
        } else {
          const sensorValues = this.options.sensors.map((sensor, idx) =>
            this.parseVarbind(varbinds[idx], sensor),
          )
          const switchValues = this.options.switches.map((sw, idx) =>
            this.parseVarbind(varbinds[sensorOids.length + idx], sw),
          )

          this.emit("response", sensorValues, switchValues, this.options)
        }
      },
    )
  }
}
