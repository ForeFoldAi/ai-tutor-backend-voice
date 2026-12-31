import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { createRedisClient } from "../../common/redis-client";
import { instanceId } from "../../common/instance-id";
import { config } from "../../config";

export type ClaimResult = "ok" | "owned_elsewhere" | "no_redis";

const ownerKey = (sessionId: string) => `voice:owner:${sessionId}`;

@Injectable()
export class SessionOwnershipService implements OnModuleDestroy {
  private readonly log = new Logger(SessionOwnershipService.name);
  private readonly owner = instanceId();
  private redis = createRedisClient("SessionOwnership");
  private redisUp = false;

  get instance(): string {
    return this.owner;
  }

  isRedisUp(): boolean {
    return this.redisUp;
  }

  async ping(): Promise<boolean> {
    const r = this.redis;
    if (!r) return false;
    try {
      const pong = await r.client.ping();
      this.redisUp = pong === "PONG";
      return this.redisUp;
    } catch {
      this.redisUp = false;
      return false;
    }
  }

  /**
   * Take live WS ownership for this instance. The newest connection wins: the gateway has already
   * checked the call belongs to this student, and a client only reconnects when its old socket is
   * gone. Refusing locked students out for up to 30 minutes after a server restart.
   */
  async claim(sessionId: string): Promise<ClaimResult> {
    const r = this.redis;
    if (!r) return "no_redis";
    const k = ownerKey(sessionId);
    try {
      await r.client.set(k, this.owner, "EX", config.sessionTtlSec);
      return "ok";
    } catch (err) {
      this.log.warn(`claim ${sessionId}: ${err}`);
      return "no_redis";
    }
  }

  /** @returns false when another server has taken this call over. */
  async release(sessionId: string): Promise<boolean> {
    const r = this.redis;
    if (!r) return true;
    const k = ownerKey(sessionId);
    try {
      const res = await r.client.eval(
        "local o = redis.call('get', KEYS[1]) if o == ARGV[1] then redis.call('del', KEYS[1]) return 1 elseif o then return 0 else return 1 end",
        1,
        k,
        this.owner,
      );
      return res !== 0;
    } catch (err) {
      this.log.debug(`release ${sessionId}: ${err}`);
      return true;
    }
  }

  async getOwner(sessionId: string): Promise<string | null> {
    const r = this.redis;
    if (!r) return null;
    try {
      return await r.client.get(ownerKey(sessionId));
    } catch {
      return null;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis?.client.quit();
  }
}
