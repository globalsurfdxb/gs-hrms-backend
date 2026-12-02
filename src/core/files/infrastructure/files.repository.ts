import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';

@Injectable()
export class FilesRepository {
  constructor(private readonly prisma: PrismaService) {}

  employeePlacement(id: string) {
    return this.prisma.employee.findUnique({ where: { id }, select: { id: true, reportingManagerId: true } });
  }

  list(ownerEmployeeId?: string) {
    return this.prisma.storedFile.findMany({
      where: ownerEmployeeId ? { ownerEmployeeId } : undefined,
      orderBy: { createdAt: 'desc' },
    });
  }

  find(id: string) {
    return this.prisma.storedFile.findUnique({ where: { id } });
  }

  create(data: Prisma.StoredFileUncheckedCreateInput) {
    return this.prisma.storedFile.create({ data });
  }

  delete(id: string) {
    return this.prisma.storedFile.delete({ where: { id } });
  }
}
