import './load-env'; // must stay first: see load-env.ts
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';

async function main() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true, rawBody: true });
  app.useLogger(app.get(Logger));
  const config = app.get(ConfigService);
  configureApp(app, { webOrigin: config.get('WEB_ORIGIN'), docs: config.get('NODE_ENV') !== 'production' });
  app.enableShutdownHooks();
  await app.listen(config.getOrThrow<number>('PORT'));
}
void main();
