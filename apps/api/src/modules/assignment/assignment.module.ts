import { Module } from '@nestjs/common';
import { AssignmentController } from './assignment.controller';
import { AssignmentService } from './assignment.service';

/** Lead assignment rules: who gets a lead that arrives without an owner. */
@Module({ controllers: [AssignmentController], providers: [AssignmentService] })
export class AssignmentModule {}
