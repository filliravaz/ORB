using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Orb.Server.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddIsMuted : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "IsMuted",
                table: "users",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<bool>(
                name: "IsSsoAdmin",
                table: "users",
                type: "boolean",
                nullable: false,
                defaultValue: false);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "IsMuted",
                table: "users");

            migrationBuilder.DropColumn(
                name: "IsSsoAdmin",
                table: "users");
        }
    }
}
