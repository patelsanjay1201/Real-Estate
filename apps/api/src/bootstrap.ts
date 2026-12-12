import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';

/** Shared by main.ts and the test harness so tests run the same pipeline as production. */
export function configureApp(app: INestApplication, opts: { webOrigin?: string; docs?: boolean } = {}) {
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.use(helmet());
  app.use(cookieParser());
  // The app itself: only the web origin, with cookies. Lead capture: any site may post (no cookies);
  // each source limits itself with its own allowed-origins list, checked in the handler.
  app.enableCors((req: { url?: string }, cb: (e: Error | null, o: object) => void) =>
    cb(
      null,
      req.url?.startsWith('/api/v1/ingest/')
        ? { origin: '*', methods: ['POST'], allowedHeaders: ['Content-Type', 'X-Api-Key'], maxAge: 600 }
        : { origin: opts.webOrigin, credentials: true },
    ),
  );
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  const express = app.getHttpAdapter().getInstance() as { set: (k: string, v: unknown) => void };
  express.set('trust proxy', 1);
  if (opts.docs) {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('Real Estate OS API').setVersion('1.0').addBearerAuth().build(),
    );
    SwaggerModule.setup('api/docs', app, doc);
  }
}
